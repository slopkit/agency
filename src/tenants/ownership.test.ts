import { describe, expect, it } from "vitest";
import { ownsAccount } from "./ownership.ts";

const api = "https://api.github.com";
const reply = (status: number, body: unknown = {}) =>
  (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;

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
