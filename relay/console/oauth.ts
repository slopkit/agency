/**
 * Forge OAuth (authorization code + PKCE) for the relay console: GitLab's,
 * or a GitHub App's user sign-in with `KIT_CONSOLE_FORGE=github`.
 *
 * The console acts as the signed-in human: every forge read and write uses
 * their token, so visibility and permissions come from the forge itself.
 */
import { pkcePair, randomState } from "./crypto.ts";
import { gitlabApiUrlForBase } from "../../src/gitlab/env.ts";
import { gitlabFetch } from "../../src/gitlab/http.ts";
import {
  GITHUB_API_URL,
  GITHUB_WEB_URL,
  GitHubRequestError,
  githubFetch,
  type GitHubResponse,
} from "../../src/github/http.ts";

export type OAuthConfig = {
  /** Which forge signs people in; GitLab when absent. */
  forge?: "gitlab" | "github";
  /** e.g. https://gitlab.techtailors.net, https://github.com */
  baseUrl: string;
  /** GitHub's REST base (`https://api.github.com`); GitLab derives its own. */
  apiUrl?: string;
  clientId: string;
  clientSecret: string;
  /**
   * Canonical public origin of this deployment, e.g. https://relay.slopkit.dev.
   * A review app overrides it per request (its own host), so the redirect and
   * the session cookie land on the host the person is actually looking at.
   */
  origin: string;
};

/** The redirect GitLab must send the browser back to. */
export function redirectUriFor(origin: string): string {
  return `${origin.replace(/\/$/, "")}/auth/callback`;
}

export const OAUTH_SCOPES = ["api", "read_user"] as const;

/** The forge's name, for what the console tells a person. */
export function forgeName(config: OAuthConfig | null | undefined): string {
  return config?.forge === "github" ? "GitHub" : "GitLab";
}

export function oauthConfigFromEnv(
  env: NodeJS.ProcessEnv,
): OAuthConfig | null {
  if ((env.KIT_CONSOLE_FORGE || "").trim().toLowerCase() === "github") {
    const clientId = (env.KIT_CONSOLE_OAUTH_CLIENT_ID || "").trim();
    const clientSecret = (env.KIT_CONSOLE_OAUTH_CLIENT_SECRET || "").trim();
    const origin = (env.RELAY_PUBLIC_ORIGIN || "").trim().replace(/\/$/, "");
    if (!clientId || !clientSecret || !origin) return null;
    return {
      forge: "github",
      baseUrl: (env.KIT_FORGE_WEB_URL || GITHUB_WEB_URL).trim().replace(/\/$/, ""),
      apiUrl: (env.GITHUB_API_URL || GITHUB_API_URL).trim().replace(/\/$/, ""),
      clientId,
      clientSecret,
      origin,
    };
  }
  const baseUrl = (env.GITLAB_HOST || env.GITLAB_URL || "").trim().replace(
    /\/$/,
    "",
  );
  const clientId = (env.KIT_CONSOLE_OAUTH_CLIENT_ID || "").trim();
  const clientSecret = (env.KIT_CONSOLE_OAUTH_CLIENT_SECRET || "").trim();
  const origin = (env.RELAY_PUBLIC_ORIGIN || "").trim().replace(/\/$/, "");
  const missing: string[] = [];
  if (!baseUrl) missing.push("GITLAB_HOST");
  if (!clientId) missing.push("KIT_CONSOLE_OAUTH_CLIENT_ID");
  if (!clientSecret) missing.push("KIT_CONSOLE_OAUTH_CLIENT_SECRET");
  if (!origin) missing.push("RELAY_PUBLIC_ORIGIN");
  if (missing.length) return null;
  return {
    baseUrl: baseUrl.startsWith("http") ? baseUrl : `https://${baseUrl}`,
    clientId,
    clientSecret,
    origin,
  };
}

export type OAuthChallenge = {
  state: string;
  verifier: string;
};

export function beginAuthorization(
  config: OAuthConfig,
  origin: string = config.origin,
): { url: string; challenge: OAuthChallenge } {
  const { verifier, challenge } = pkcePair();
  const state = randomState();
  const github = config.forge === "github";
  const url = new URL(
    `${config.baseUrl}${github ? "/login/oauth/authorize" : "/oauth/authorize"}`,
  );
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", redirectUriFor(origin));
  url.searchParams.set("response_type", "code");
  // A GitHub App's user token carries the App's permissions, not scopes.
  if (!github) url.searchParams.set("scope", OAUTH_SCOPES.join(" "));
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  return { url: url.toString(), challenge: { state, verifier } };
}

export type GitLabTokens = {
  accessToken: string;
  refreshToken?: string;
  /** Epoch ms. */
  accessExpiresAt: number;
};

type TokenResponse = {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  token_type?: string;
  error?: string;
  error_description?: string;
};

/**
 * GitLab answered and said no. `code` is GitLab's own OAuth error
 * (`invalid_grant`, `invalid_client`, …), which is what the console shows the
 * person: "GitLab refused the sign-in" is not actionable, the code is.
 */
export class GitLabOAuthError extends Error {
  /** GitLab's OAuth error code, when the body carried one. */
  readonly code?: string;
  /** HTTP status of the failing call, when the body did not carry a code. */
  readonly status?: number;

  constructor(message: string, details: { code?: string; status?: number }) {
    super(message);
    this.name = "GitLabOAuthError";
    this.code = details.code;
    this.status = details.status;
  }
}

/**
 * How long a GitHub token without `expires_in` is kept: an OAuth App's
 * tokens do not expire, and there is no refresh token to renew them with.
 */
const NON_EXPIRING_TTL_SECONDS = 30 * 24 * 3600;

function tokensFromResponse(
  body: TokenResponse,
  status: number,
  forge: OAuthConfig["forge"] = "gitlab",
): GitLabTokens {
  if (!body.access_token) {
    throw new GitLabOAuthError(
      `gitlab oauth: ${body.error || "no access_token"}${
        body.error_description ? ` (${body.error_description})` : ""
      }`,
      { code: body.error, status },
    );
  }
  const ttlSeconds = Number(
    body.expires_in ?? (forge === "github" ? NON_EXPIRING_TTL_SECONDS : 7200),
  );
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    // Refresh a minute early so a request never races the expiry.
    accessExpiresAt: Date.now() + Math.max(60, ttlSeconds - 60) * 1000,
  };
}

async function postToken(
  config: OAuthConfig,
  form: Record<string, string>,
  fetchImpl: typeof fetch,
): Promise<GitLabTokens> {
  const github = config.forge === "github";
  const res = await fetchImpl(
    `${config.baseUrl}${github ? "/login/oauth/access_token" : "/oauth/token"}`,
    {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        // GitHub answers form-encoded unless asked for JSON.
        accept: "application/json",
      },
      body: new URLSearchParams(form).toString(),
    },
  );
  const body = await res.json() as TokenResponse;
  return tokensFromResponse(body, res.status, config.forge);
}

export function exchangeCode(
  config: OAuthConfig,
  input: { code: string; verifier: string; origin?: string },
  fetchImpl: typeof fetch = fetch,
): Promise<GitLabTokens> {
  return postToken(config, {
    client_id: config.clientId,
    client_secret: config.clientSecret,
    code: input.code,
    grant_type: "authorization_code",
    // Must be byte-identical to the one the browser was sent with.
    redirect_uri: redirectUriFor(input.origin || config.origin),
    code_verifier: input.verifier,
  }, fetchImpl);
}

export function refreshAccessToken(
  config: OAuthConfig,
  refreshToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GitLabTokens> {
  return postToken(config, {
    client_id: config.clientId,
    client_secret: config.clientSecret,
    grant_type: "refresh_token",
    refresh_token: refreshToken,
  }, fetchImpl);
}

export type GitLabUser = { id: number; username: string; name: string };

export async function fetchCurrentUser(
  config: OAuthConfig,
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
): Promise<GitLabUser> {
  if (config.forge === "github") {
    let res: GitHubResponse<{ id?: number; login?: string; name?: string | null }>;
    try {
      res = await githubFetch({ apiUrl: config.apiUrl, token: accessToken, fetchFn: fetchImpl }, { path: "/user" });
    } catch (err) {
      if (!(err instanceof GitHubRequestError)) throw err;
      throw new GitLabOAuthError(`github user lookup failed: ${err.status}`, {
        status: err.status,
      });
    }
    const body = res.data;
    if (typeof body?.id !== "number" || !body.login) {
      throw new GitLabOAuthError("github user lookup returned an unexpected body", {
        status: res.status,
      });
    }
    return { id: body.id, username: body.login, name: body.name || body.login };
  }
  const res = await gitlabFetch({
    apiUrl: gitlabApiUrlForBase(config.baseUrl),
    token: accessToken,
    authScheme: "bearer",
    fetchFn: fetchImpl,
    path: "/user",
  });
  if (!res.ok) {
    throw new GitLabOAuthError(`gitlab user lookup failed: ${res.status}`, {
      status: res.status,
    });
  }
  const body = await res.json() as Partial<GitLabUser>;
  if (typeof body.id !== "number" || !body.username) {
    throw new GitLabOAuthError(
      "gitlab user lookup returned an unexpected body",
      { status: res.status },
    );
  }
  return {
    id: body.id,
    username: body.username,
    name: body.name || body.username,
  };
}
