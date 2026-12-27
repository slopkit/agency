import { describe, expect, it } from "vitest";
import { ownedAccounts } from "./ownership.ts";

const api = "https://api.github.com";
const who = { token: "t", apiUrl: api, userId: 10, username: "Bob" };
const reply = (status: number, body: unknown = [], headers: Record<string, string> = {}) =>
  (async () => new Response(JSON.stringify(body), { status, headers })) as typeof fetch;
const org = (id: number, login: string, role = "admin", state = "active") => ({ state, role, organization: { id, login } });

describe("ownedAccounts", () => {
  it("maps the user's own id and every org they actively administer, by id, following pages", async () => {
    const seen: string[] = [];
    const fetchFn = (async (url: string) => {
      seen.push(url);
      if (url.endsWith("page=2")) return new Response(JSON.stringify([org(31, "Beta")]), { status: 200 });
      return new Response(JSON.stringify([org(30, "Acme"), org(32, "member-only", "member"), org(33, "pending", "admin", "pending")]), {
        status: 200,
        headers: { link: `<${api}/user/memberships/orgs?page=2>; rel="next"` },
      });
    }) as typeof fetch;
    expect([...(await ownedAccounts(who, fetchFn))]).toEqual([[10, "bob"], [30, "acme"], [31, "beta"]]);
    expect(seen).toEqual([`${api}/user/memberships/orgs?state=active&per_page=100`, `${api}/user/memberships/orgs?page=2`]);
  });

  it("decides by id: an org that took over a login the user's account had is not the user's", async () => {
    // The user renamed away from "acme"; somebody else's org registered it.
    const owned = await ownedAccounts({ ...who, userId: 10, username: "acme-renamed" }, reply(200, [org(77, "other", "admin")]));
    expect(owned.has(10)).toBe(true);
    expect([...owned.values()]).not.toContain("acme");
  });

  it("is only the user when the token may not read memberships", async () => {
    expect([...(await ownedAccounts(who, reply(403)))]).toEqual([[10, "bob"]]);
    expect([...(await ownedAccounts(who, reply(404)))]).toEqual([[10, "bob"]]);
  });

  it("drops a membership without a numeric id", async () => {
    const page = [{ state: "active", role: "admin", organization: { login: "noid" } }, org(0, "zero")];
    expect([...(await ownedAccounts(who, reply(200, page)))]).toEqual([[10, "bob"]]);
  });

  it("keeps the orgs already found when a later page answers 403 or 404", async () => {
    for (const status of [403, 404]) {
      const fetchFn = (async (url: string) => {
        if (url.endsWith("page=2")) return new Response("{}", { status });
        return new Response(JSON.stringify([org(30, "Acme")]), {
          status: 200,
          headers: { link: `<${api}/user/memberships/orgs?page=2>; rel="next"` },
        });
      }) as typeof fetch;
      expect([...(await ownedAccounts(who, fetchFn))]).toEqual([[10, "bob"], [30, "acme"]]);
    }
  });

  it("treats a plain 403 as not an owner even with rate-limit headers left over", async () => {
    expect([...(await ownedAccounts(who, reply(403, {}, { "x-ratelimit-remaining": "4999" })))]).toEqual([[10, "bob"]]);
  });

  it("throws on a rate limit or a failure, so the route answers 503 and not a wrong 403", async () => {
    await expect(ownedAccounts(who, reply(403, {}, { "x-ratelimit-remaining": "0" }))).rejects.toThrow(/rate limit/);
    await expect(ownedAccounts(who, reply(403, {}, { "retry-after": "60" }))).rejects.toThrow(/rate limit/);
    await expect(ownedAccounts(who, reply(429))).rejects.toThrow(/rate limit/);
    await expect(ownedAccounts(who, reply(502))).rejects.toThrow(/HTTP 502/);
  });
});
