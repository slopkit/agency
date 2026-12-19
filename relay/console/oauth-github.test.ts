import { describe, expect, it } from "vitest";
import {
  beginAuthorization,
  exchangeCode,
  fetchCurrentUser,
  forgeName,
  oauthConfigFromEnv,
} from "./oauth.ts";
import { createLiveDeps } from "./live.ts";

const env = {
  KIT_CONSOLE_FORGE: "github",
  KIT_CONSOLE_OAUTH_CLIENT_ID: "Iv1.abc",
  KIT_CONSOLE_OAUTH_CLIENT_SECRET: "secret",
  RELAY_PUBLIC_ORIGIN: "https://relay.example",
};

describe("console sign-in with GitHub", () => {
  const config = oauthConfigFromEnv(env);

  it("reads a GitHub App's client from the env", () => {
    expect(config).toEqual({
      forge: "github",
      baseUrl: "https://github.com",
      apiUrl: "https://api.github.com",
      clientId: "Iv1.abc",
      clientSecret: "secret",
      origin: "https://relay.example",
    });
    expect(forgeName(config)).toBe("GitHub");
    expect(oauthConfigFromEnv({ ...env, KIT_CONSOLE_OAUTH_CLIENT_ID: "" })).toBeNull();
  });

  it("sends the person to GitHub's authorize page with PKCE and no scope", () => {
    const { url } = beginAuthorization(config!);
    const parsed = new URL(url);
    expect(parsed.origin + parsed.pathname).toBe("https://github.com/login/oauth/authorize");
    expect(parsed.searchParams.get("redirect_uri")).toBe("https://relay.example/auth/callback");
    expect(parsed.searchParams.get("code_challenge_method")).toBe("S256");
    expect(parsed.searchParams.has("scope")).toBe(false);
  });

  it("exchanges the code for JSON tokens and reads the GitHub user", async () => {
    const calls: Array<{ url: string; accept: string | null; auth: string | null }> = [];
    const fetchFn = ((input: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      calls.push({ url: input, accept: headers.get("accept"), auth: headers.get("authorization") });
      if (input.endsWith("/login/oauth/access_token")) {
        return Promise.resolve(Response.json({
          access_token: "ghu_x",
          refresh_token: "ghr_y",
          expires_in: 28800,
        }));
      }
      return Promise.resolve(Response.json({ id: 9, login: "octo", name: null }));
    }) as unknown as typeof fetch;
    const tokens = await exchangeCode(config!, { code: "c", verifier: "v" }, fetchFn);
    expect(tokens.accessToken).toBe("ghu_x");
    expect(tokens.refreshToken).toBe("ghr_y");
    expect(calls[0]?.accept).toBe("application/json");
    expect(await fetchCurrentUser(config!, "ghu_x", fetchFn)).toEqual({
      id: 9,
      username: "octo",
      name: "octo",
    });
    expect(calls[1]).toEqual({
      url: "https://api.github.com/user",
      accept: "application/vnd.github+json",
      auth: "Bearer ghu_x",
    });
  });

  it("refuses an error answer GitHub sends with status 200", async () => {
    const fetchFn = (() =>
      Promise.resolve(Response.json({ error: "bad_verification_code" }))) as unknown as typeof fetch;
    await expect(exchangeCode(config!, { code: "c", verifier: "v" }, fetchFn))
      .rejects.toMatchObject({ code: "bad_verification_code" });
  });
});

describe("console reads on GitHub", () => {
  it("lists the person's repositories and reads changes by repository id", async () => {
    const urls: string[] = [];
    const fetchFn = ((input: string) => {
      const url = new URL(input);
      urls.push(url.pathname + url.search);
      if (url.pathname === "/user/repos") {
        return Promise.resolve(Response.json([{ id: 55, full_name: "acme/app", name: "app" }]));
      }
      return Promise.resolve(Response.json([]));
    }) as unknown as typeof fetch;
    const deps = createLiveDeps({
      env: { KIT_CONSOLE_FORGE: "github" },
      fetchFn,
      runtime: { list: () => Promise.resolve([]) },
    });
    expect(await deps.projects("ghu_x")).toEqual([{ id: 55, path: "acme/app", name: "app" }]);
    expect(await deps.mrs(55, "ghu_x")).toEqual([]);
    expect(urls).toEqual([
      "/user/repos?sort=pushed&per_page=100",
      "/repositories/55/pulls?state=open&per_page=100",
    ]);
  });
});
