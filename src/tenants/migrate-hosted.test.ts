import { describe, expect, it } from "vitest";
import type { HostedApp } from "./hosted.ts";
import { createMemoryTenantStore } from "./memory-store.ts";
import { applyMigration, describePlan, isLegacyHostedId, planMigration, type Installation } from "./migrate-hosted.ts";
import type { SecretStore } from "./secrets.ts";
import type { Tenant } from "./types.ts";

const app: HostedApp = {
  appId: "1", slug: "slopkit-agency", keyRef: "bao://platform/github-app#private_key",
  webhookSecretRef: "bao://platform/github-app#webhook_secret", apiUrl: "https://api.github.com", webUrl: "https://github.com",
};
const tenant = (id: string, createdAt = "2026-06-01T10:00:00.000Z", extra: Partial<Tenant> = {}): Tenant =>
  ({ id, name: id.slice(3), connections: [], runtimes: [], createdAt, ...extra });
const install = (id: number, accountId: number, login: string, createdAt = "2026-06-01T09:59:00.000Z"): Installation =>
  ({ id, account: { id: accountId, login }, created_at: createdAt });

describe("planMigration (the dry run)", () => {
  it("knows a legacy id from an account id", () => {
    expect(isLegacyHostedId("gh-acme")).toBe(true);
    expect(isLegacyHostedId("gh-42")).toBe(false);
    expect(isLegacyHostedId("acme")).toBe(false);
  });

  it("maps a legacy tenant to the installation with its login that existed when it was made", () => {
    const plan = planMigration({
      tenants: [tenant("gh-acme"), tenant("gh-42")],
      waitlist: [], invites: [],
      installations: [install(500, 42, "other"), install(501, 7, "Acme")],
    });
    expect(plan.moves).toEqual([{ legacyId: "gh-acme", tenantId: "gh-7", account: { id: 7, login: "Acme" }, installationId: 501, how: "installation" }]);
    expect(plan.skips).toEqual([]);
  });

  it("skips a login someone registered again and installed with after the tenant was made", () => {
    // A (id 7) made gh-acme, renamed and uninstalled; B (id 9) took "acme" later.
    const plan = planMigration({
      tenants: [tenant("gh-acme")],
      waitlist: [], invites: [],
      installations: [install(600, 9, "acme", "2026-09-01T00:00:00.000Z")],
    });
    expect(plan.moves).toEqual([]);
    expect(describePlan(plan)).toEqual([
      "skip gh-acme: the installation with this login (600) is newer than the tenant: the login may belong to another account now; map it with --map",
    ]);
  });

  it("skips a renamed account, and takes it with --map", () => {
    const input = { tenants: [tenant("gh-acme")], waitlist: [], invites: [], installations: [install(501, 7, "acme-renamed")] };
    expect(planMigration(input).skips[0]?.reason).toMatch(/no installation has this login/);
    const mapped = planMigration({ ...input, map: new Map([["gh-acme", 501]]) });
    expect(mapped.moves).toEqual([{ legacyId: "gh-acme", tenantId: "gh-7", account: { id: 7, login: "acme-renamed" }, installationId: 501, how: "map" }]);
    expect(planMigration({ ...input, map: new Map([["gh-acme", 999]]) }).skips[0]?.reason).toMatch(/does not have/);
  });

  it("skips a move onto a tenant that exists, and a tenant without a creation time", () => {
    const plan = planMigration({
      tenants: [tenant("gh-acme"), tenant("gh-7"), { ...tenant("gh-beta"), createdAt: undefined }],
      waitlist: [], invites: [],
      installations: [install(501, 7, "acme"), install(502, 8, "beta")],
    });
    expect(plan.moves).toEqual([]);
    expect(plan.skips.map((s) => s.what)).toEqual(["gh-acme", "gh-beta"]);
  });

  it("gives waitlist rows the account id of their installation, and invites one only by an installation", () => {
    const plan = planMigration({
      tenants: [],
      waitlist: [
        { login: "bob", installationId: 700, createdAt: "" },
        { login: "gone", installationId: 701, createdAt: "" },
        { login: "has", installationId: 702, accountId: 5, createdAt: "" },
      ],
      invites: [{ login: "carol", createdAt: "" }, { login: "dave", createdAt: "" }, { login: "erin", accountId: 3, createdAt: "" }],
      installations: [install(700, 77, "bob-renamed"), install(703, 88, "Carol")],
    });
    expect(plan.waitlist).toEqual([{ login: "bob", installationId: 700, accountId: 77 }]);
    expect(plan.invites).toEqual([{ login: "carol", accountId: 88, installationId: 703 }]);
    expect(plan.skips.map((s) => s.what)).toEqual(["waitlist gone", "invite dave"]);
  });
});

describe("applyMigration", () => {
  it("moves the tenant whole, revokes its tokens and deletes its OpenBao paths", async () => {
    const store = createMemoryTenantStore();
    await store.putTenant({ id: "gh-acme", name: "acme" });
    await store.putRuntime("gh-acme", { name: "own", url: "https://rig.acme.test", tokenRef: "bao://tenant/gh-acme/runtime/own#token" });
    await store.putRuntime("gh-acme", { name: "slopkit-shared", url: "https://rig-runtime.slopkit.dev", tokenRef: "bao://platform/runtime/shared#token" });
    await store.putTenant({ id: "gh-acme", name: "acme", defaultRuntime: "own" });
    await store.setSuspended("gh-acme", true);
    await store.putWaitlist({ login: "bob", installationId: 700 });
    await store.invite("carol");
    const values = new Map<string, string>([
      ["bao://tenant/gh-acme/runtime/own#token", "rig_own"],
      ["bao://tenant/gh-acme/runtime/slopkit-shared/session#token", JSON.stringify({ token: "s", id: "jti-s" })],
      ["bao://tenant/gh-acme/runtime/slopkit-shared/manage#token", JSON.stringify({ token: "m", id: "jti-m" })],
    ]);
    const removed: string[] = [];
    const secrets: SecretStore = {
      get: async (ref) => values.get(ref) ?? null,
      put: async (ref, value) => void values.set(ref, value),
      remove: async (ref) => void removed.push(ref),
    };
    const revokes: Array<{ labels: string[]; ids: string[] }> = [];
    const plan = planMigration({
      tenants: await store.list(), waitlist: await store.waitlist(), invites: await store.invites(),
      installations: [install(501, 7, "acme", "2000-01-01T00:00:00.000Z"), install(700, 77, "bob"), install(703, 88, "carol")],
    });
    const lines: string[] = [];
    await applyMigration(plan, {
      store, secrets, app, log: (l) => lines.push(l),
      revoke: async (labels, ids) => (revokes.push({ labels, ids }), ids.map((id) => `shared:${id}`)),
    });
    const [moved, ...rest] = await store.list();
    expect(rest).toEqual([]);
    expect(moved).toMatchObject({ id: "gh-7", name: "acme", defaultRuntime: "own", suspended: true });
    expect(moved?.runtimes.find((r) => r.name === "own")?.tokenRef).toBe("bao://tenant/gh-7/runtime/own#token");
    expect(moved?.runtimes.find((r) => r.name === "slopkit-shared")?.tokenRef).toBe("bao://platform/runtime/shared#token");
    expect(moved?.connections[0]).toMatchObject({ id: "gh-7", tenantId: "gh-7" });
    expect(values.get("bao://tenant/gh-7/runtime/own#token")).toBe("rig_own");
    expect(revokes).toEqual([{ labels: ["hosted/gh-acme", "hosted/gh-acme/manage"], ids: ["jti-s", "jti-m"] }]);
    expect(removed.sort()).toEqual([
      "bao://tenant/gh-acme/runtime/own#token",
      "bao://tenant/gh-acme/runtime/own/manage#token",
      "bao://tenant/gh-acme/runtime/own/session#token",
      "bao://tenant/gh-acme/runtime/slopkit-shared/manage#token",
      "bao://tenant/gh-acme/runtime/slopkit-shared/session#token",
    ]);
    expect((await store.waitlist())[0]?.accountId).toBe(77);
    expect((await store.invitedAccount(88))?.login).toBe("carol");
    expect(lines[0]).toMatch(/^moved gh-acme -> gh-7; revoked shared:jti-s, shared:jti-m/);
  });

  it("refuses to run without a store that writes and deletes", async () => {
    const plan = { moves: [], waitlist: [], invites: [], skips: [] };
    await expect(applyMigration(plan, {
      store: createMemoryTenantStore(), secrets: { get: async () => null }, app, revoke: async () => [],
    })).rejects.toThrow(/OpenBao/);
  });
});
