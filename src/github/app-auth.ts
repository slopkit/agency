/**
 * GitHub App authentication: the App's JWT, and installation tokens minted
 * with it. An installation token lives an hour; `installationTokenSource`
 * caches one and mints the next once less than 40 minutes of it are left.
 */
import { createSign } from "node:crypto";
import { githubRequest, type GitHubCall } from "./http.ts";

export type GitHubAppCredentials = {
  appId: string;
  /** The App's private key, PEM. */
  privateKey: string;
};

function base64url(input: string | Buffer): string {
  return Buffer.from(input).toString("base64url");
}

/**
 * The App's JWT (RS256), valid ten minutes. Issued a minute in the past, as
 * GitHub recommends, so a clock a little ahead of GitHub's is not refused.
 */
export function appJwt(app: GitHubAppCredentials, nowMs = Date.now()): string {
  const now = Math.floor(nowMs / 1000);
  const header = base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const payload = base64url(
    JSON.stringify({ iat: now - 60, exp: now + 9 * 60, iss: app.appId }),
  );
  const signer = createSign("RSA-SHA256");
  signer.update(`${header}.${payload}`);
  const signature = signer.sign(app.privateKey).toString("base64url");
  return `${header}.${payload}.${signature}`;
}

type CallBase = Omit<GitHubCall, "token">;

/** The installation of the App on `owner/repo`. */
export async function repoInstallationId(
  base: CallBase,
  app: GitHubAppCredentials,
  repoPath: string,
): Promise<number> {
  const res = await githubRequest<{ id: number }>(
    { ...base, token: appJwt(app) },
    { path: `/repos/${repoPath}/installation` },
  );
  return res.id;
}

/** Mint one installation token, optionally narrowed to some repositories. */
export async function mintInstallationToken(
  base: CallBase,
  app: GitHubAppCredentials,
  installationId: number,
  opts: { repositories?: string[]; nowMs?: number } = {},
): Promise<{ token: string; expiresAt: string }> {
  const res = await githubRequest<{ token: string; expires_at: string }>(
    { ...base, token: appJwt(app, opts.nowMs) },
    {
      method: "POST",
      path: `/app/installations/${installationId}/access_tokens`,
      ...(opts.repositories ? { body: { repositories: opts.repositories } } : {}),
    },
  );
  return { token: res.token, expiresAt: res.expires_at };
}

/**
 * A token goes into an agent session with each turn, and the session uses it
 * until the turn ends. Minting the next one with 40 minutes left gives every
 * turn at least that long; turns rarely run past it.
 */
const REFRESH_BEFORE_MS = 40 * 60_000;

/**
 * A function answering a valid installation token for `repoPath`, cached
 * until 40 minutes before it expires. Concurrent callers share one mint.
 */
export function installationTokenSource(
  base: CallBase,
  app: GitHubAppCredentials,
  repoPath: string,
  now: () => number = Date.now,
): () => Promise<string> {
  let cached: { token: string; expiresAtMs: number } | null = null;
  let pending: Promise<string> | null = null;
  return () => {
    if (cached && cached.expiresAtMs - REFRESH_BEFORE_MS > now()) {
      return Promise.resolve(cached.token);
    }
    pending ??= (async () => {
      try {
        const installation = await repoInstallationId(base, app, repoPath);
        const minted = await mintInstallationToken(base, app, installation, {
          nowMs: now(),
        });
        cached = {
          token: minted.token,
          expiresAtMs: Date.parse(minted.expiresAt),
        };
        return minted.token;
      } finally {
        pending = null;
      }
    })();
    return pending;
  };
}
