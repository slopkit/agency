import { describe, expect, it } from "vitest";
import { appInstallations, parseArgs, runtimeRevoker } from "./migrate-hosted-tenants.ts";

describe("migrate-hosted-tenants", () => {
  it("is a dry run unless told --write, and reads --map", () => {
    expect(parseArgs([])).toEqual({ write: false, map: new Map() });
    expect(parseArgs(["--map", "gh-acme=501", "--write"])).toEqual({ write: true, map: new Map([["gh-acme", 501]]) });
    expect(() => parseArgs(["--map", "gh-7=x"])).toThrow(/--map/);
    expect(() => parseArgs(["--force"])).toThrow(/unknown argument/);
  });

  it("lists every installation with the App JWT, page by page", async () => {
    const seen: string[] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      seen.push(`${new Headers(init?.headers).get("authorization")} ${url}`);
      const page2 = url.includes("page=2");
      return new Response(JSON.stringify([{ id: page2 ? 2 : 1, account: { id: page2 ? 20 : 10, login: "a" }, created_at: "t" }]), {
        status: 200,
        headers: page2 ? {} : { link: '<https://api.github.test/app/installations?page=2>; rel="next"' },
      });
    }) as typeof fetch;
    const got = await appInstallations("https://api.github.test/", "jwt", fetchFn);
    expect(got.map((i) => i.account.id)).toEqual([10, 20]);
    expect(seen).toEqual([
      "Bearer jwt https://api.github.test/app/installations?per_page=100",
      "Bearer jwt https://api.github.test/app/installations?page=2",
    ]);
  });

  it("revokes the legacy labels and stored ids on every SlopKit runtime, with its admin token", async () => {
    const seen: string[] = [];
    const fetchFn = (async (url: string, init?: RequestInit) => {
      seen.push(`${init?.method ?? "GET"} ${url} ${new Headers(init?.headers).get("authorization")}`);
      if (url.endsWith("/v1/tokens")) {
        return new Response(JSON.stringify({ tokens: [
          { id: "a", label: "hosted/gh-acme" }, { id: "b", label: "hosted/gh-acme/manage" },
          { id: "c", label: "hosted/gh-7" }, { id: "d", label: "x", revoked: true }, { id: "e", label: "other" },
        ] }), { status: 200 });
      }
      return new Response(null, { status: 204 });
    }) as typeof fetch;
    const env = { KIT_HOSTED_RUNTIMES: JSON.stringify([{ name: "shared", label: "S", url: "https://rig.test/", tokenRef: "bao://platform/runtime/shared#token" }]) };
    const revoke = runtimeRevoker(env, { get: async () => "admin" }, fetchFn);
    expect(await revoke(["hosted/gh-acme", "hosted/gh-acme/manage"], ["e"])).toEqual(["shared:a", "shared:b", "shared:e"]);
    expect(seen).toEqual([
      "GET https://rig.test/v1/tokens Bearer admin",
      "DELETE https://rig.test/v1/tokens/a Bearer admin",
      "DELETE https://rig.test/v1/tokens/b Bearer admin",
      "DELETE https://rig.test/v1/tokens/e Bearer admin",
    ]);
  });
});
