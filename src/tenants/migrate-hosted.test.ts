import { describe, expect, it } from "vitest";
import type { HostedApp } from "./hosted.ts";
import { createMemoryTenantStore } from "./memory-store.ts";
import {
  accountsToLookUp,
  applyMigration,
  describePlan,
  isLegacyHostedId,
  planMigration,
  type AccountFacts,
  type ApplyDeps,
  type Installation,
  type JournalEntry,
} from "./migrate-hosted.ts";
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
const OLD = "2015-01-01T00:00:00Z";
const facts = (...ids: number[]) => new Map<number, AccountFacts>(ids.map((id) => [id, { createdAt: OLD }]));
const none = { waitlist: [], invites: [] };

describe("planMigration (the dry run)", () => {
  it("knows a legacy id from an account id", () => {
    expect(isLegacyHostedId("gh-acme")).toBe(true);
    expect(isLegacyHostedId("gh-42")).toBe(false);
    expect(isLegacyHostedId("acme")).toBe(false);
  });

  it("maps by login only the one installation that made the tenant, and prints the evidence", () => {
    const plan = planMigration({
      tenants: [tenant("gh-acme"), { ...tenant("gh-42"), name: "other" }], ...none,
      installations: [install(500, 42, "other"), install(501, 7, "Acme")],
      accounts: facts(7),
    });
    expect(plan.moves).toEqual([{
      legacyId: "gh-acme", tenantId: "gh-7", account: { id: 7, login: "Acme" }, installationId: 501, how: "login",
      evidence: `account Acme id 7 created ${OLD}, installation 501 created 2026-06-01T09:59:00.000Z, tenant created 2026-06-01T10:00:00.000Z`,
    }]);
    expect(describePlan(plan)[0]).toMatch(/^move gh-acme -> gh-7 \(by login; account Acme id 7 created .*installation 501 created/);
    expect(plan.skips).toEqual([]);
  });

  it("refuses the rename swap: B installed early under another login, then took A's login", () => {
    // B (id 9) installed as "zed" before gh-acme existed and waits; A (id 7)
    // made gh-acme, then renamed to "acme-new"; B renamed "zed" -> "acme".
    // Each check alone, with A's installation out of the picture (A's would
    // turn auto-mapping off for the run; see the next test).
    const installations = [install(600, 9, "acme", "2026-05-01T00:00:00.000Z")];
    const waitlist = [{ login: "zed", installationId: 600 }];
    const input = { tenants: [tenant("gh-acme")], waitlist, invites: [], installations, accounts: facts(7, 9) };
    const plan = planMigration(input);
    expect(plan.moves).toEqual([]);
    expect(plan.skips[0]).toEqual({
      what: "gh-acme",
      reason: "installation 600 (account id 9) is on the waitlist, so it was never admitted as this tenant; check it and map it with --map gh-acme=<installation id>",
    });
    // Not waitlisted (B was admitted under its own login, or the row is gone): a sign-in still gives it away.
    const signedIn = planMigration({ ...input, waitlist: [], signIns: [{ userId: 7, username: "acme" }] });
    expect(signedIn.moves).toEqual([]);
    expect(signedIn.skips[0]?.reason).toMatch(/signed in as user id 7, not 9/);
    // An account made after the tenant cannot own it.
    const young = planMigration({ ...input, waitlist: [], accounts: new Map([[9, { createdAt: "2026-07-01T00:00:00Z" }]]) });
    expect(young.skips[0]?.reason).toMatch(/account 9 was made 2026-07-01T00:00:00Z, after the tenant/);
    // Unknown account age: skipped too.
    expect(planMigration({ ...input, waitlist: [], accounts: new Map() }).skips[0]?.reason).toMatch(/did not say when account 9 was made/);
    // The admin maps it to A's installation by hand.
    const mapped = planMigration({ ...input, installations: [...installations, install(501, 7, "acme-new")], map: new Map([["gh-acme", 501]]) });
    expect(mapped.doubts).toEqual([]);
    expect(mapped.moves).toMatchObject([{ legacyId: "gh-acme", tenantId: "gh-7", how: "map" }]);
  });

  it("refuses every auto-map when the run shows a rename: B admitted as zed renamed into A's old login, no sign-in left", () => {
    // A (id 7) made gh-acme and renamed to acme-new; B (id 9), admitted as
    // gh-zed, then renamed zed -> acme. Nothing is waitlisted and A signed
    // out, so B's installation passes every per-tenant check for gh-acme.
    const input = {
      tenants: [tenant("gh-acme"), tenant("gh-zed"), tenant("gh-beta")], ...none,
      installations: [install(600, 9, "acme", "2026-05-01T00:00:00.000Z"), install(501, 7, "acme-new"), install(502, 8, "beta")],
      accounts: facts(7, 8, 9),
    };
    const plan = planMigration(input);
    expect(plan.moves).toEqual([]);
    expect(plan.doubts).toEqual([
      "gh-zed: no installation has login zed now (a rename, or an uninstall)",
      "installation 501 (account acme-new id 7) matches no tenant and is not waiting (a rename, or a tenant removed while installed)",
    ]);
    // Even gh-beta, which nothing is wrong with, waits for --map.
    expect(plan.skips.map((x) => x.what)).toEqual(["gh-acme", "gh-zed", "gh-beta"]);
    expect(plan.skips[0]?.reason).toMatch(/^auto-mapping is off for this run/);
    expect(describePlan(plan).slice(0, 3)).toEqual([
      `doubt ${plan.doubts[0]}`,
      `doubt ${plan.doubts[1]}`,
      "doubt: so no tenant is mapped by its login in this run; give every one --map",
    ]);
    // Every tenant mapped by hand goes through.
    const mapped = planMigration({ ...input, map: new Map([["gh-acme", 501], ["gh-zed", 600], ["gh-beta", 502]]) });
    expect(mapped.moves.map((m) => [m.legacyId, m.tenantId, m.how])).toEqual([
      ["gh-acme", "gh-7", "map"], ["gh-zed", "gh-9", "map"], ["gh-beta", "gh-8", "map"],
    ]);
  });

  it("skips a login someone installed with after the tenant was made, and two installations with one login", () => {
    const later = planMigration({
      tenants: [tenant("gh-acme")], ...none,
      installations: [install(600, 9, "acme", "2026-09-01T00:00:00.000Z")], accounts: facts(9),
    });
    expect(describePlan(later)).toEqual([
      "skip gh-acme: installation 600 (account id 9) was made 2026-09-01T00:00:00.000Z, after the tenant (2026-06-01T10:00:00.000Z): the login may belong to another account now; check it and map it with --map gh-acme=<installation id>",
    ]);
    const two = planMigration({
      tenants: [tenant("gh-acme")], ...none,
      installations: [install(600, 9, "acme"), install(601, 10, "ACME")], accounts: facts(9, 10),
    });
    expect(two.skips[0]?.reason).toMatch(/^2 installations have this login \(600, 601\)/);
  });

  it("skips a renamed account, and takes it with --map", () => {
    const input = { tenants: [tenant("gh-acme")], ...none, installations: [install(501, 7, "acme-renamed")], accounts: facts(7) };
    expect(planMigration(input).skips[0]?.reason).toMatch(/auto-mapping is off/);
    expect(planMigration(input).doubts[0]).toMatch(/gh-acme: no installation has login acme/);
    const mapped = planMigration({ ...input, map: new Map([["gh-acme", 501]]) });
    expect(mapped.moves).toMatchObject([{ legacyId: "gh-acme", tenantId: "gh-7", account: { id: 7, login: "acme-renamed" }, installationId: 501, how: "map" }]);
    expect(planMigration({ ...input, map: new Map([["gh-acme", 999]]) }).skips[0]?.reason).toMatch(/does not have/);
  });

  it("asks GitHub about the candidates' accounts and the mapped ones only", () => {
    const installations = [install(1, 10, "acme"), install(2, 20, "other"), install(3, 30, "mapped")];
    expect(accountsToLookUp({ tenants: [tenant("gh-acme"), tenant("gh-5")], installations, map: new Map([["gh-x", 3]]) }).map((i) => i.id))
      .toEqual([1, 3]);
  });

  it("skips a move onto a tenant that exists, and a tenant without a creation time", () => {
    const plan = planMigration({
      tenants: [tenant("gh-acme"), tenant("gh-7"), { ...tenant("gh-beta"), createdAt: undefined }], ...none,
      installations: [install(501, 7, "acme"), install(502, 8, "beta")], accounts: facts(7, 8),
    });
    expect(plan.moves).toEqual([]);
    expect(plan.skips.map((s) => s.what)).toEqual(["gh-acme", "gh-beta"]);
  });

  it("finishes a move the journal names, whatever the login says now", () => {
    const journal: JournalEntry[] = [
      { legacyId: "gh-acme", tenantId: "gh-7", installationId: 501, targetWritten: true },
      { legacyId: "gh-gone", tenantId: "gh-8", installationId: 502 },
    ];
    const plan = planMigration({
      tenants: [tenant("gh-acme"), tenant("gh-7")], ...none,
      // Someone else has the login now; the journal still names id 7.
      installations: [install(600, 9, "acme"), install(501, 7, "renamed")], accounts: facts(9), journal,
    });
    expect(plan.moves).toMatchObject([{ legacyId: "gh-acme", tenantId: "gh-7", how: "resume", installationId: 501 }]);
    expect(plan.finished).toEqual([journal[1]]);
    expect(plan.skips).toEqual([]);
  });

  it("doubts a tenant named after its own number: an all-digit login's legacy tenant reads as an account id", () => {
    const plan = planMigration({
      tenants: [{ ...tenant("gh-12345"), name: "12345" }, tenant("gh-acme")], ...none,
      installations: [install(501, 7, "acme")], accounts: facts(7),
    });
    expect(plan.doubts).toEqual([expect.stringMatching(/^gh-12345: named 12345, its own number/)]);
    expect(plan.moves).toEqual([]);
  });

  it("does not resume onto a gh-<id> the earlier run did not make, nor over a different --map", () => {
    const base = {
      tenants: [tenant("gh-acme"), tenant("gh-7")], ...none,
      installations: [install(501, 7, "acme"), install(502, 8, "other")], accounts: facts(7, 8),
    };
    const foreign = planMigration({ ...base, journal: [{ legacyId: "gh-acme", tenantId: "gh-7", installationId: 501 }] });
    expect(foreign.moves).toEqual([]);
    expect(foreign.skips[0]?.reason).toMatch(/gh-7 exists and that run did not make it.*--forget gh-acme/);
    const remapped = planMigration({
      ...base, journal: [{ legacyId: "gh-acme", tenantId: "gh-7", installationId: 501, targetWritten: true }],
      map: new Map([["gh-acme", 502]]),
    });
    expect(remapped.moves).toEqual([]);
    expect(remapped.skips[0]?.reason).toMatch(/not installation 502; --forget gh-acme first/);
  });

  it("gives waitlist rows the account id of their installation, drops a duplicate, and never matches an invite by login", () => {
    const plan = planMigration({
      tenants: [],
      waitlist: [
        { login: "bob", installationId: 700, createdAt: "2026-01-01" },
        { login: "bob-renamed", installationId: 700, createdAt: "2026-02-01" },
        { login: "gone", installationId: 701 },
        { login: "dave", installationId: 704, accountId: 99 },
      ],
      invites: [{ login: "carol" }, { login: "erin", accountId: 5 }],
      installations: [install(700, 77, "bob-renamed"), install(703, 88, "carol"), install(704, 99, "dave")],
      accounts: new Map(),
    });
    expect(plan.waitlist).toEqual([{ login: "bob-renamed", installationId: 700, accountId: 77 }]);
    expect(plan.waitlistDrops).toEqual([{ login: "bob", installationId: 700, reason: "installation 700 waits as bob-renamed too" }]);
    expect(plan.skips.map((s) => s.what)).toEqual(["waitlist gone", "invite carol"]);
    expect(plan.skips[1]?.reason).toMatch(/invite again in the console/);
  });
});

/** A store, secrets and journal for applying, with a revoke that can be made to fail. */
async function world() {
  const store = createMemoryTenantStore();
  await store.putTenant({ id: "gh-acme", name: "acme" });
  await store.putRuntime("gh-acme", { name: "own", url: "https://rig.acme.test", tokenRef: "bao://tenant/gh-acme/runtime/own#token" });
  await store.putRuntime("gh-acme", { name: "slopkit-shared", url: "https://rig-runtime.slopkit.dev", tokenRef: "bao://platform/runtime/shared#token" });
  await store.putTenant({ id: "gh-acme", name: "acme", defaultRuntime: "own" });
  await store.setSuspended("gh-acme", true);
  const values = new Map<string, string>([
    ["bao://tenant/gh-acme/runtime/own#token", "rig_own"],
    ["bao://tenant/gh-acme/runtime/slopkit-shared/session#token", JSON.stringify({ token: "s", id: "jti-s" })],
    ["bao://tenant/gh-acme/runtime/slopkit-shared/manage#token", JSON.stringify({ token: "m", id: "jti-m" })],
  ]);
  const removed: string[] = [];
  const secrets: SecretStore = {
    get: async (ref) => values.get(ref) ?? null,
    put: async (ref, value) => void values.set(ref, value),
    remove: async (ref) => {
      removed.push(ref);
      values.delete(ref);
    },
  };
  const journal = new Map<string, JournalEntry>();
  const revokes: Array<{ labels: string[]; ids: string[] }> = [];
  let revokeFails = false;
  const lines: string[] = [];
  const fixes: unknown[] = [];
  const deps: ApplyDeps = {
    store, secrets, app, log: (l) => lines.push(l),
    journalStart: async (e) => void (journal.has(e.legacyId) || journal.set(e.legacyId, e)),
    journalTargetWritten: async (id) => void journal.set(id, { ...journal.get(id)!, targetWritten: true }),
    journalEnd: async (id) => void journal.delete(id),
    fixWaitlist: async (f) => void fixes.push(f),
    dropWaitlist: async (d) => void fixes.push({ drop: d }),
    revoke: async (labels, ids) => {
      if (revokeFails) throw new Error("shared: GET /v1/tokens: HTTP 502");
      revokes.push({ labels, ids });
      return ids.map((id) => `shared:${id}`);
    },
  };
  const plan = async () => planMigration({
    tenants: await store.list(), ...none, journal: [...journal.values()],
    installations: [install(501, 7, "acme", "2000-01-01T00:00:00.000Z")], accounts: facts(7),
  });
  return { store, values, removed, journal, revokes, lines, fixes, deps, plan, failRevoke: (v: boolean) => void (revokeFails = v) };
}

describe("applyMigration", () => {
  it("moves the tenant whole, revokes its tokens, deletes its OpenBao paths, then removes it", async () => {
    const w = await world();
    await applyMigration(await w.plan(), w.deps);
    const [moved, ...rest] = await w.store.list();
    expect(rest).toEqual([]);
    expect(moved).toMatchObject({ id: "gh-7", name: "acme", defaultRuntime: "own", suspended: true });
    expect(moved?.runtimes.find((r) => r.name === "own")?.tokenRef).toBe("bao://tenant/gh-7/runtime/own#token");
    expect(moved?.runtimes.find((r) => r.name === "slopkit-shared")?.tokenRef).toBe("bao://platform/runtime/shared#token");
    expect(moved?.connections[0]).toMatchObject({ id: "gh-7", tenantId: "gh-7" });
    expect(w.values.get("bao://tenant/gh-7/runtime/own#token")).toBe("rig_own");
    expect(w.revokes).toEqual([{ labels: ["hosted/gh-acme", "hosted/gh-acme/manage"], ids: ["jti-s", "jti-m"] }]);
    expect([...w.removed].sort()).toEqual([
      "bao://tenant/gh-acme/runtime/own#token",
      "bao://tenant/gh-acme/runtime/own/manage#token",
      "bao://tenant/gh-acme/runtime/own/session#token",
      "bao://tenant/gh-acme/runtime/slopkit-shared/manage#token",
      "bao://tenant/gh-acme/runtime/slopkit-shared/session#token",
    ]);
    expect(w.journal.size).toBe(0);
    expect(w.lines[0]).toMatch(/^moved gh-acme -> gh-7; revoked shared:jti-s, shared:jti-m/);
  });

  it("keeps the legacy tenant when the revoke fails, and a rerun finishes from the journal", async () => {
    const w = await world();
    w.failRevoke(true);
    await expect(applyMigration(await w.plan(), w.deps)).rejects.toThrow(/HTTP 502/);
    // Nothing deleted, the legacy tenant still there, the move journaled.
    expect((await w.store.list()).map((t) => t.id).sort()).toEqual(["gh-7", "gh-acme"]);
    expect(w.removed).toEqual([]);
    expect([...w.journal.keys()]).toEqual(["gh-acme"]);
    w.failRevoke(false);
    const again = await w.plan();
    expect(again.skips).toEqual([]);
    expect(again.moves).toMatchObject([{ legacyId: "gh-acme", tenantId: "gh-7", how: "resume" }]);
    await applyMigration(again, w.deps);
    expect((await w.store.list()).map((t) => t.id)).toEqual(["gh-7"]);
    expect(w.revokes).toHaveLength(1);
    expect(w.removed).toHaveLength(5);
    expect(w.values.get("bao://tenant/gh-7/runtime/own#token")).toBe("rig_own");
    expect(w.journal.size).toBe(0);
    // A third run has nothing to do.
    const third = await w.plan();
    expect(third.moves).toEqual([]);
    expect(third.finished).toEqual([]);
  });

  it("finishes a run that stopped after the OpenBao deletes: the own token is copied already", async () => {
    const w = await world();
    const plan = await w.plan();
    const remove = w.store.removeTenant;
    w.store.removeTenant = async () => {
      throw new Error("connection lost");
    };
    await expect(applyMigration(plan, w.deps)).rejects.toThrow(/connection lost/);
    expect(w.values.has("bao://tenant/gh-acme/runtime/own#token")).toBe(false);
    w.store.removeTenant = remove;
    await applyMigration(await w.plan(), w.deps);
    expect((await w.store.list()).map((t) => t.id)).toEqual(["gh-7"]);
    expect(w.values.get("bao://tenant/gh-7/runtime/own#token")).toBe("rig_own");
  });

  it("refuses to run without a store that writes and deletes", async () => {
    const w = await world();
    await expect(applyMigration(await w.plan(), { ...w.deps, secrets: { get: async () => null } })).rejects.toThrow(/OpenBao/);
  });
});
