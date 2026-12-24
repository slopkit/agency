/**
 * The offline move of hosted tenants from login ids (`gh-<login>`) to account
 * ids (`gh-<account id>`), which `scripts/migrate-hosted-tenants.ts` runs
 * before the relay that keys on ids is deployed.
 *
 * The account id comes from the hosted App's installations, which GitHub
 * keeps by id: never from `GET /users/<login>`, which answers for whoever
 * holds the login now. A legacy tenant maps to the one installation whose
 * account has the tenant's login and which existed when the tenant was made;
 * an account that renamed since, or a login someone else installed with
 * later, matches nothing and is skipped with the reason, for an admin to map
 * by hand (`--map gh-<login>=<installation id>`).
 *
 * Moving a tenant writes `gh-<id>` with the legacy tenant's runtimes (an own
 * runtime's token copied to the new path), default runtime and suspension,
 * removes `gh-<login>`, revokes the runtime tokens minted for it
 * (`hosted/gh-<login>` and `hosted/gh-<login>/manage`, which never expired
 * before), and deletes its OpenBao paths. Waitlist rows get the account id of
 * their installation. Invites without an id get one only when an
 * installation has their login; the rest are listed for the admin.
 */
import {
  OWN_RUNTIME,
  hostedAccountId,
  hostedConnection,
  ownRuntimeRef,
  type HostedAccount,
  type HostedApp,
} from "./hosted.ts";
import type { InviteEntry, TenantStore, WaitlistEntry } from "./store.ts";
import type { SecretStore } from "./secrets.ts";
import { tenantRuntimeLabel, tenantRuntimeRefs } from "./tenant-runtime-token.ts";
import type { Tenant } from "./types.ts";

/** An App installation as `GET /app/installations` lists it. */
export type Installation = {
  id: number;
  account: { id: number; login: string };
  created_at: string;
};

/** How much later than its installation a tenant may have been made. */
const CREATED_SLACK_MS = 10 * 60 * 1000;

export type TenantMove = {
  legacyId: string;
  tenantId: string;
  account: HostedAccount;
  installationId: number;
  how: "installation" | "map";
};
export type Skip = { what: string; reason: string };
export type WaitlistFix = { login: string; installationId: number; accountId: number };
export type InviteFix = { login: string; accountId: number; installationId: number };

export type MigrationPlan = {
  moves: TenantMove[];
  waitlist: WaitlistFix[];
  invites: InviteFix[];
  skips: Skip[];
};

/** `gh-<login>`: a hosted tenant id that is not an account id. */
export function isLegacyHostedId(id: string): boolean {
  return /^gh-[a-z0-9][a-z0-9-]*$/.test(id) && hostedAccountId(id) === null;
}

const lower = (s: string) => s.toLowerCase();

/** What the migration would do; reads nothing and writes nothing. */
export function planMigration(input: {
  tenants: Tenant[];
  waitlist: WaitlistEntry[];
  invites: InviteEntry[];
  installations: Installation[];
  /** `gh-<login>` → installation id, from `--map`. */
  map?: Map<string, number>;
}): MigrationPlan {
  const plan: MigrationPlan = { moves: [], waitlist: [], invites: [], skips: [] };
  const byInstallation = new Map(input.installations.map((i) => [i.id, i]));
  const existing = new Set(input.tenants.map((t) => t.id));
  const taken = new Set<string>();
  for (const tenant of input.tenants) {
    if (!isLegacyHostedId(tenant.id)) continue;
    const login = tenant.id.slice("gh-".length);
    const mapped = input.map?.get(tenant.id);
    let installation: Installation | undefined;
    let how: TenantMove["how"] = "installation";
    if (mapped !== undefined) {
      installation = byInstallation.get(mapped);
      how = "map";
      if (!installation) {
        plan.skips.push({ what: tenant.id, reason: `--map names installation ${mapped}, which the App does not have` });
        continue;
      }
    } else {
      const created = tenant.createdAt ? Date.parse(tenant.createdAt) : NaN;
      if (!Number.isFinite(created)) {
        plan.skips.push({ what: tenant.id, reason: "the tenant has no creation time; map it with --map" });
        continue;
      }
      const sameLogin = input.installations.filter((i) => lower(i.account.login) === login);
      const candidates = sameLogin.filter((i) => Date.parse(i.created_at) <= created + CREATED_SLACK_MS);
      if (candidates.length !== 1) {
        const reason = sameLogin.length === 0
          ? "no installation has this login now (the account renamed, or uninstalled); map it with --map"
          : candidates.length === 0
          ? `the installation with this login (${sameLogin.map((i) => i.id).join(", ")}) is newer than the tenant: the login may belong to another account now; map it with --map`
          : `${candidates.length} installations fit (${candidates.map((i) => i.id).join(", ")}); map it with --map`;
        plan.skips.push({ what: tenant.id, reason });
        continue;
      }
      installation = candidates[0]!;
    }
    const account = { id: installation.account.id, login: installation.account.login };
    const tenantId = `gh-${account.id}`;
    if (existing.has(tenantId) || taken.has(tenantId)) {
      plan.skips.push({ what: tenant.id, reason: `${tenantId} exists already; remove one of the two by hand` });
      continue;
    }
    taken.add(tenantId);
    plan.moves.push({ legacyId: tenant.id, tenantId, account, installationId: installation.id, how });
  }
  for (const row of input.waitlist) {
    if (row.accountId) continue;
    const installation = byInstallation.get(row.installationId);
    if (!installation) {
      plan.skips.push({ what: `waitlist ${row.login}`, reason: `installation ${row.installationId} is gone; remove the row` });
      continue;
    }
    plan.waitlist.push({ login: row.login, installationId: row.installationId, accountId: installation.account.id });
  }
  for (const invite of input.invites) {
    if (invite.accountId) continue;
    const matches = input.installations.filter((i) => lower(i.account.login) === lower(invite.login));
    if (matches.length !== 1) {
      plan.skips.push({
        what: `invite ${invite.login}`,
        reason: "no installation has this login yet: it admits nobody; uninvite it and invite again in the console (which records the id)",
      });
      continue;
    }
    plan.invites.push({ login: invite.login, accountId: matches[0]!.account.id, installationId: matches[0]!.id });
  }
  return plan;
}

/** One line per planned change and skip, for the dry run and the log. */
export function describePlan(plan: MigrationPlan): string[] {
  return [
    ...plan.moves.map((m) =>
      `move ${m.legacyId} -> ${m.tenantId} (account ${m.account.login}, installation ${m.installationId}${m.how === "map" ? ", by --map" : ""})`
    ),
    ...plan.waitlist.map((w) => `waitlist ${w.login}: account id ${w.accountId} (installation ${w.installationId})`),
    ...plan.invites.map((i) => `invite ${i.login}: account id ${i.accountId} (installation ${i.installationId}; check it is the account you invited)`),
    ...plan.skips.map((s) => `skip ${s.what}: ${s.reason}`),
  ];
}

export type ApplyDeps = {
  store: TenantStore;
  secrets: SecretStore;
  app: HostedApp;
  /**
   * Revoke every token with one of `labels` on each SlopKit runtime, and the
   * ids given; returns what it revoked, as `<runtime>:<token id>`.
   */
  revoke(labels: string[], ids: string[]): Promise<string[]>;
  log?: (line: string) => void;
};

function storedTokenId(raw: string | null): string | undefined {
  if (!raw?.trim().startsWith("{")) return undefined;
  try {
    const id = (JSON.parse(raw) as { id?: unknown }).id;
    return typeof id === "string" ? id : undefined;
  } catch {
    return undefined;
  }
}

/** Do what `plan` says. Each tenant is moved whole before the next. */
export async function applyMigration(plan: MigrationPlan, deps: ApplyDeps): Promise<void> {
  const { store, secrets } = deps;
  const log = deps.log ?? console.log;
  if (!secrets.put || !secrets.remove) throw new Error("the migration needs OpenBao to write and delete (BAO_ADDR, BAO_TOKEN)");
  const tenants = new Map((await store.list()).map((t) => [t.id, t]));
  for (const move of plan.moves) {
    const legacy = tenants.get(move.legacyId);
    if (!legacy) {
      log(`skip ${move.legacyId}: gone since the plan was made`);
      continue;
    }
    await store.putTenant({ id: move.tenantId, name: move.account.login, defaultRuntime: null });
    await store.putConnection(hostedConnection(move.account, deps.app));
    for (const runtime of legacy.runtimes) {
      let tokenRef = runtime.tokenRef;
      if (runtime.name === OWN_RUNTIME && runtime.tokenRef === ownRuntimeRef(move.legacyId)) {
        const value = await secrets.get(runtime.tokenRef);
        if (!value) throw new Error(`${move.legacyId}: ${runtime.tokenRef} is empty; set the runtime again after the move`);
        tokenRef = ownRuntimeRef(move.tenantId);
        await secrets.put(tokenRef, value);
      }
      await store.putRuntime(move.tenantId, { ...runtime, tokenRef });
    }
    await store.putTenant({ id: move.tenantId, name: move.account.login, defaultRuntime: legacy.defaultRuntime ?? null });
    if (legacy.suspended) await store.setSuspended(move.tenantId, true);
    await store.removeTenant(move.legacyId);
    // Its tokens: the stored ids, and by label whatever else was minted.
    const label = tenantRuntimeLabel(move.legacyId);
    const ids: string[] = [];
    const paths: string[] = [];
    for (const runtime of legacy.runtimes) {
      const refs = tenantRuntimeRefs(move.legacyId, runtime.name);
      for (const ref of [refs.session, refs.manage]) {
        paths.push(ref);
        const id = storedTokenId(await secrets.get(ref).catch(() => null));
        if (id) ids.push(id);
      }
    }
    const revoked = await deps.revoke([label, `${label}/manage`], ids);
    for (const ref of [...paths, ownRuntimeRef(move.legacyId)]) await secrets.remove(ref);
    log(`moved ${move.legacyId} -> ${move.tenantId}; revoked ${revoked.length ? revoked.join(", ") : "no tokens"}; deleted ${paths.length + 1} OpenBao paths`);
  }
  for (const fix of plan.waitlist) {
    await store.putWaitlist({ login: fix.login, installationId: fix.installationId, accountId: fix.accountId });
    log(`waitlist ${fix.login}: account id ${fix.accountId}`);
  }
  for (const fix of plan.invites) {
    await store.invite(fix.login, undefined, fix.accountId);
    log(`invite ${fix.login}: account id ${fix.accountId}`);
  }
}
