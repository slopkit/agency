import { describe, expect, it } from "vitest";
import { checkOwnRuntime } from "./runtime-check.ts";

const offered = [{ name: "shared", label: "Shared", url: "https://rig-runtime.slopkit.dev", tokenRef: "bao://p#t" }];
const policy = { offered, blockedNets: ["51.255.95.233/32"] };
const ok200 = (async () => new Response("[]", { status: 200 })) as typeof fetch;
const deps = (addresses: string[], fetchFn = ok200) => ({ lookup: async () => addresses, fetch: fetchFn });

describe("checkOwnRuntime", () => {
  it("accepts a public https runtime that answers with the token", async () => {
    let auth = "";
    const fetchFn = (async (_url: string, init?: RequestInit) => {
      auth = (init?.headers as Record<string, string> | undefined)?.authorization ?? "";
      return new Response("[]", { status: 200 });
    }) as typeof fetch;
    expect(await checkOwnRuntime({ url: "https://rig.acme.test/", token: "tok" }, policy, deps(["203.0.113.9"], fetchFn)))
      .toEqual({ ok: true, url: "https://rig.acme.test" });
    expect(auth).toBe("Bearer tok");
  });

  it("refuses http", async () => {
    expect(await checkOwnRuntime({ url: "http://rig.acme.test", token: "t" }, policy, deps(["203.0.113.9"])))
      .toEqual({ ok: false, problem: "the runtime URL must be https" });
  });

  it("refuses a SlopKit runtime's host", async () => {
    const r = await checkOwnRuntime({ url: "https://RIG-RUNTIME.slopkit.dev", token: "t" }, policy, deps(["203.0.113.9"]));
    expect(r).toEqual({ ok: false, problem: "that host is a SlopKit runtime; ask SlopKit to attach it" });
  });

  it.each([
    ["51.255.95.233"], ["10.0.0.5"], ["127.0.0.1"], ["169.254.1.1"], ["100.64.0.1"],
    ["::1"], ["fd00::1"], ["fe80::1"], ["::ffff:10.0.0.5"],
  ])("refuses an address in a blocked network (%s)", async (address) => {
    const r = await checkOwnRuntime({ url: "https://rig.acme.test", token: "t" }, policy, deps(["203.0.113.9", address]));
    expect(r).toEqual({ ok: false, problem: "the runtime's host resolves to a blocked network" });
  });

  it("refuses a host that does not resolve", async () => {
    const r = await checkOwnRuntime({ url: "https://rig.acme.test", token: "t" }, policy, deps([]));
    expect(r).toEqual({ ok: false, problem: "the runtime's host does not resolve" });
  });

  it("refuses a runtime that rejects the token or redirects", async () => {
    for (const status of [401, 302]) {
      const fetchFn = (async () => new Response("", { status })) as typeof fetch;
      const r = await checkOwnRuntime({ url: "https://rig.acme.test", token: "t" }, policy, deps(["203.0.113.9"], fetchFn));
      expect(r).toEqual({ ok: false, problem: `the runtime answered GET /v1/sessions with HTTP ${status}` });
    }
  });

  it("refuses an empty token", async () => {
    expect(await checkOwnRuntime({ url: "https://rig.acme.test", token: " " }, policy, deps(["203.0.113.9"])))
      .toEqual({ ok: false, problem: "the runtime token is empty" });
  });
});
