import { beforeEach, describe, expect, it, vi } from "vitest";
import { SecretConflict, type SecretStore } from "./secrets.ts";
import type { RuntimeRegistration } from "./types.ts";

const shared: RuntimeRegistration = { name: "shared", url: "https://rig.slopkit.test", tokenRef: "bao://platform/runtime/shared#token" };
const SESSION = "bao://tenant/gh-5/runtime/shared/session#token";
const MANAGE = "bao://tenant/gh-5/runtime/shared/manage#token";

/** An OpenBao KV v2 path per ref: versions and check-and-set, as the server keeps them. */
function kv(initial: Record<string, string> = {}) {
  const paths = new Map<string, { value: string; version: number }>();
  for (const [ref, value] of Object.entries(initial)) paths.set(ref, { value, version: 1 });
  const store: SecretStore = {
    get: async (ref) => (ref === shared.tokenRef ? "platform-admin" : paths.get(ref)?.value ?? null),
    versioned: async (ref) => ({ value: paths.get(ref)?.value ?? null, version: paths.get(ref)?.version ?? 0 }),
    put: async (ref, value, opts) => {
      const current = paths.get(ref)?.version ?? 0;
      if (opts?.cas !== undefined && opts.cas !== current) throw new SecretConflict(`${ref}: cas ${opts.cas} != ${current}`);
      paths.set(ref, { value, version: current + 1 });
    },
  };
  return { store, paths };
}

/**
 * A runtime that mints tokens and, like Rig, refuses a `replaces` of a token
 * it already revoked. `gate` holds each mint until released.
 */
function runtime() {
  const revoked = new Set<string>();
  let n = 0;
  const minted: string[] = [];
  const fetchFn = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body)) as { replaces?: string; manages?: string[] };
    await new Promise((r) => setTimeout(r, 5));
    if (body.replaces && revoked.has(body.replaces)) {
      return new Response(JSON.stringify({ error: "replaces: token revoked" }), { status: 409 });
    }
    if (body.replaces) revoked.add(body.replaces);
    const token = `${body.manages ? "manage" : "session"}-${++n}`;
    minted.push(token);
    return new Response(JSON.stringify({ id: `t${n}`, token }), { status: 201 });
  }) as unknown as typeof fetch;
  return { fetchFn, revoked, minted };
}

/** A fresh copy of the module: one per relay replica, each with its own in-process guard. */
async function replica() {
  vi.resetModules();
  return await import("./tenant-runtime-token.ts");
}

const noSleep = () => new Promise<void>((r) => setTimeout(r, 2));

describe("tenant token renewal across replicas", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("mints once when two replicas renew at the same moment, and both use the new token", async () => {
    const a = await replica();
    const b = await replica();
    const now = 1_000_000;
    const old = (token: string) => JSON.stringify({ token, id: "o", expiresAt: now + a.TENANT_TOKEN_RENEW_MS - 1 });
    const { store, paths } = kv({ [SESSION]: old("old-session"), [MANAGE]: old("old-manage") });
    const rig = runtime();
    vi.spyOn(console, "log").mockImplementation(() => {});
    const opts = { tenantId: "gh-5", runtime: shared, secrets: store, fetchFn: rig.fetchFn, now: () => now, sleep: noSleep };
    const [x, y] = await Promise.all([a.tenantRuntimeTokens(opts), b.tenantRuntimeTokens(opts)]);
    expect(x).toEqual(y);
    expect(rig.minted).toHaveLength(2);
    expect(rig.revoked).toEqual(new Set(["old-session", "old-manage"]));
    expect([x.session, x.manage]).not.toContain("old-session");
    expect(rig.revoked.has(x.session) || rig.revoked.has(x.manage)).toBe(false);
    expect(JSON.parse(paths.get(SESSION)!.value)).toMatchObject({ token: x.session });
    expect(JSON.parse(paths.get(SESSION)!.value).claim).toBeUndefined();
  });

  it("mints once on two first builds, the second replica waiting for the first's token", async () => {
    const a = await replica();
    const b = await replica();
    const { store } = kv();
    const rig = runtime();
    vi.spyOn(console, "log").mockImplementation(() => {});
    const opts = { tenantId: "gh-5", runtime: shared, secrets: store, fetchFn: rig.fetchFn, now: () => 1_000_000, sleep: noSleep };
    const [x, y] = await Promise.all([a.tenantRuntimeTokens(opts), b.tenantRuntimeTokens(opts)]);
    expect(x).toEqual(y);
    expect(rig.minted).toHaveLength(2);
  });

  it("takes what another replica stored when its own replaces is refused", async () => {
    const a = await replica();
    const now = 1_000_000;
    const { store, paths } = kv({ [SESSION]: JSON.stringify({ token: "old", id: "o", expiresAt: now + 1000 }) });
    const rig = runtime();
    rig.revoked.add("old");
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    // The runtime refuses: the claim is given back and the still valid token kept.
    const got = await a.tenantRuntimeTokens({ tenantId: "gh-5", runtime: shared, secrets: store, fetchFn: rig.fetchFn, now: () => now, sleep: noSleep });
    expect(got.session).toBe("old");
    expect(JSON.parse(paths.get(SESSION)!.value).claim).toBeUndefined();
  });

  it("waits out another replica's claim instead of handing out the token it is about to revoke", async () => {
    const a = await replica();
    let now = 1_000_000;
    const { store, paths } = kv({
      [SESSION]: JSON.stringify({ token: "old", id: "o", expiresAt: now + 1000, claim: { until: now + 60_000 } }),
      [MANAGE]: JSON.stringify({ token: "m", id: "m", expiresAt: now + a.TENANT_TOKEN_TTL_MS }),
    });
    const rig = runtime();
    let sleeps = 0;
    const sleep = async () => {
      // The other replica stores its new token while this one waits.
      if (++sleeps === 2) paths.set(SESSION, { value: JSON.stringify({ token: "winner", id: "w", expiresAt: now + a.TENANT_TOKEN_TTL_MS }), version: 9 });
      now += 1000;
    };
    const got = await a.tenantRuntimeTokens({ tenantId: "gh-5", runtime: shared, secrets: store, fetchFn: rig.fetchFn, now: () => now, sleep });
    expect(got.session).toBe("winner");
    expect(rig.minted).toEqual([]);
  });
});
