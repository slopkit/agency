import { describe, expect, it } from "vitest";
import { ownedOrgs, ownsAccount } from "./ownership.ts";

const api = "https://api.github.com";
const reply = (status: number, body: unknown = {}, headers: Record<string, string> = {}) =>
  (async () => new Response(JSON.stringify(body), { status, headers })) as typeof fetch;

describe("ownsAccount", () => {
  it("is the user's own account, case-insensitively, without asking GitHub", async () => {
    const never = (async () => { throw new Error("no call expected"); }) as typeof fetch;
    expect(await ownsAccount({ login: "Wito-Dev", username: "wito-dev", token: "t", apiUrl: api }, never)).toBe(true);
  });

  it("is an org the user is an active admin of", async () => {
    let seen = "";
    const fetchFn = (async (url: string) => {
      seen = url;
      return new Response(JSON.stringify({ state: "active", role: "admin" }), { status: 200 });
    }) as typeof fetch;
    expect(await ownsAccount({ login: "acme", username: "bob", token: "t", apiUrl: api }, fetchFn)).toBe(true);
    expect(seen).toBe("https://api.github.com/user/memberships/orgs/acme");
  });

  it("refuses a plain member, a pending admin, and a stranger", async () => {
    const who = { login: "acme", username: "bob", token: "t", apiUrl: api };
    expect(await ownsAccount(who, reply(200, { state: "active", role: "member" }))).toBe(false);
    expect(await ownsAccount(who, reply(200, { state: "pending", role: "admin" }))).toBe(false);
    expect(await ownsAccount(who, reply(404))).toBe(false);
    expect(await ownsAccount(who, reply(403))).toBe(false);
  });

  it("throws when GitHub fails", async () => {
    await expect(ownsAccount({ login: "acme", username: "bob", token: "t", apiUrl: api }, reply(502)))
      .rejects.toThrow(/HTTP 502/);
  });
});

describe("ownsAccount on a rate limit", () => {
  const who = { login: "acme", username: "bob", token: "t", apiUrl: api };

  it("throws on a 403 or 429 that says the limit is used up", async () => {
    await expect(ownsAccount(who, reply(403, {}, { "x-ratelimit-remaining": "0" }))).rejects.toThrow(/rate limit/);
    await expect(ownsAccount(who, reply(403, {}, { "retry-after": "60" }))).rejects.toThrow(/rate limit/);
    await expect(ownsAccount(who, reply(429, {}, { "retry-after": "60" }))).rejects.toThrow(/rate limit/);
    await expect(ownsAccount(who, reply(429))).rejects.toThrow(/rate limit/);
  });

  it("keeps a plain 403 as not an owner", async () => {
    expect(await ownsAccount(who, reply(403, {}, { "x-ratelimit-remaining": "4999" }))).toBe(false);
  });
});

describe("ownedOrgs", () => {
  const input = { token: "t", apiUrl: api };

  it("returns the lowercased orgs the user is an admin of, following pages", async () => {
    const seen: string[] = [];
    const fetchFn = (async (url: string) => {
      seen.push(url);
      if (url.includes("page=2")) {
        return new Response(JSON.stringify([
          { state: "active", role: "admin", organization: { login: "Second-Org" } },
        ]), { status: 200 });
      }
      return new Response(JSON.stringify([
        { state: "active", role: "admin", organization: { login: "Acme" } },
        { state: "active", role: "member", organization: { login: "plain" } },
      ]), {
        status: 200,
        headers: { link: `<${api}/user/memberships/orgs?state=active&per_page=100&page=2>; rel="next", <${api}/user/memberships/orgs?state=active&per_page=100&page=2>; rel="last"` },
      });
    }) as typeof fetch;
    expect(await ownedOrgs(input, fetchFn)).toEqual(new Set(["acme", "second-org"]));
    expect(seen).toEqual([
      `${api}/user/memberships/orgs?state=active&per_page=100`,
      `${api}/user/memberships/orgs?state=active&per_page=100&page=2`,
    ]);
  });

  it("is empty when the token may not read memberships", async () => {
    expect(await ownedOrgs(input, reply(403))).toEqual(new Set());
  });

  it("throws on a rate limit or a failure", async () => {
    await expect(ownedOrgs(input, reply(429, [], { "retry-after": "5" }))).rejects.toThrow(/rate limit/);
    await expect(ownedOrgs(input, reply(502))).rejects.toThrow(/HTTP 502/);
  });
});
