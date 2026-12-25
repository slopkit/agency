/**
 * The offline move of hosted tenants from login ids (`gh-<login>`) to account
 * ids (`gh-<account id>`), which `scripts/migrate-hosted-tenants.ts` runs
 * while the relay is stopped, before the relay that keys on ids is deployed.
 *
 * What a legacy tenant record holds: its id (the login), a name, a default
 * runtime, a creation time, the App connection (the App's settings, nothing
 * of the account's) and its runtimes. Nothing id-like: no installation id, no
 * repository id, no account id. So the account has to be found from the
 * login, which GitHub lets anyone take once its owner renames, and the
 * migration maps one by itself only when all of these hold:
 *
 * - exactly one installation of the App has the login now;
 * - that installation existed when the tenant was made (it is what made it);
 * - its account existed before the tenant was made;
 * - the installation is not on the waitlist (an account that waits was not
 *   admitted, so it is not this tenant);
 * - no console sign-in shows the login held by another GitHub user id;
 * - and nothing in the run shows a rename at all: no legacy tenant whose
 *   login no installation has, and no installation (off the waitlist) that
 *   matches no tenant. A rename shows up as both, and the checks above miss
 *   an attacker admitted under their own login who renamed into a victim's
 *   old login once the victim renamed away (sign-in rows go at logout). So
 *   one sign of a rename turns auto-mapping off for every tenant of the run.
 *
 * Anything else is skipped with the reason and the evidence, for an admin to
 * map by hand (`--map gh-<login>=<installation id>`). Every move prints the
 * account's id and creation time and the installation's id and creation time.
 *
 * A move is resumable: it is written to a journal before anything else, and
 * the legacy tenant is removed last, after its runtime tokens are revoked and
 * its OpenBao paths deleted. A run that stops anywhere is run again and
 * finishes the moves the journal names, whatever the logins say by then.
 *
 * Waitlist rows get the account id of their installation (installation ids
 * are GitHub's, never reused). A row whose installation is gone is skipped,
 * and of rows sharing an installation (an account renamed while waiting) only
 * the one with the installation's current login is kept. Invites from before
 * ids are not matched to anyone: an invite names a login as it was when the
 * admin typed it, so each is listed for the admin to invite again.
 */
import {
  OWN_RUNTIME,
  hostedAccountId,
  hostedConnection,
  ownRuntimeRef,
  type HostedAccount,
  type HostedApp,
} from "./hosted.ts";
import type { TenantStore } from "./store.ts";
import type { SecretStore } from "./secrets.ts";
import { tenantRuntimeLabel, tenantRuntimeRefs } from "./tenant-runtime-token.ts";
import type { Tenant } from "./types.ts";

/** An App installation as `GET /app/installations` lists it. */
export type Installation = {
  id: number;
  account: { id: number; login: string; type?: string };
  created_at: string;
};

/** What GitHub says about an account, by id. */
export type AccountFacts = { createdAt: string };

/** A waitlist row as the relay from before ids stored it. */
export type LegacyWaitlistRow = { login: string; installationId: number; accountId?: number; createdAt?: string };
/** An invite as the relay from before ids stored it. */
export type LegacyInvite = { login: string; accountId?: number };
/** A console sign-in: the GitHub user id that held `username` then. */
export type SignIn = { userId: number; username: string };
/**
 * A move a run started (`agency_hosted_migration`). `targetWritten`: the run
 * wrote `tenantId` itself, so a resume may find it; a `tenantId` that exists
 * without it was made by someone else.
 */
export type JournalEntry = { legacyId: string; tenantId: string; installationId: number; targetWritten?: boolean };

/** How much later than its installation a tenant may have been made. */
const CREATED_SLACK_MS = 10 * 60 * 1000;

export type TenantMove = {
  legacyId: string;
  tenantId: string;
  account: HostedAccount;
  installationId: number;
  how: "login" | "map" | "resume";
  /** Printed with the move: the account's and installation's creation times, the tenant's. */
  evidence: string;
};
export type Skip = { what: string; reason: string };
export type WaitlistFix = { login: string; installationId: number; accountId: number };
export type WaitlistDrop = { login: string; installationId: number; reason: string };

export type MigrationPlan = {
  moves: TenantMove[];
  waitlist: WaitlistFix[];
  waitlistDrops: WaitlistDrop[];
  /** Journal entries whose legacy tenant is gone already: only the entry is left to clear. */
  finished: JournalEntry[];
  skips: Skip[];
  /** Why auto-mapping is off for this run; empty when it is on. */
  doubts: string[];
};

/** `gh-<login>`: a hosted tenant id that is not an account id. */
export function isLegacyHostedId(id: string): boolean {
  return /^gh-[a-z0-9][a-z0-9-]*$/.test(id) && hostedAccountId(id) === null;
}

const lower = (s: string) => s.toLowerCase();

/** The installations whose account facts the plan needs: every one with a legacy tenant's login, and every mapped one. */
export function accountsToLookUp(input: { tenants: Tenant[]; installations: Installation[]; map?: Map<string, number> }): Installation[] {
  const logins = new Set(input.tenants.filter((t) => isLegacyHostedId(t.id)).map((t) => t.id.slice("gh-".length)));
  const mapped = new Set(input.map?.values() ?? []);
  return input.installations.filter((i) => logins.has(lower(i.account.login)) || mapped.has(i.id));
}

/** What the migration would do; reads nothing and writes nothing. */
export function planMigration(input: {
  tenants: Tenant[];
  waitlist: LegacyWaitlistRow[];
  invites: LegacyInvite[];
  installations: Installation[];
  /** Account id → what GitHub says of it; `accountsToLookUp` names which. */
  accounts: Map<number, AccountFacts>;
  signIns?: SignIn[];
  journal?: JournalEntry[];
  /** `gh-<login>` → installation id, from `--map`. */
  map?: Map<string, number>;
}): MigrationPlan {
  const plan: MigrationPlan = { moves: [], waitlist: [], waitlistDrops: [], finished: [], skips: [], doubts: renameDoubts(input) };
  const byInstallation = new Map(input.installations.map((i) => [i.id, i]));
  const existing = new Map(input.tenants.map((t) => [t.id, t]));
  const journal = new Map((input.journal ?? []).map((j) => [j.legacyId, j]));
  const waiting = new Set(input.waitlist.map((w) => w.installationId));
  const taken = new Set<string>();
  const evidenceOf = (installation: Installation, tenant: Tenant) => {
    const facts = input.accounts.get(installation.account.id);
    return `account ${installation.account.login} id ${installation.account.id} created ${facts?.createdAt ?? "unknown"}, ` +
      `installation ${installation.id} created ${installation.created_at}, tenant created ${tenant.createdAt ?? "unknown"}`;
  };

  for (const entry of journal.values()) {
    if (!existing.has(entry.legacyId)) plan.finished.push(entry);
  }

  for (const tenant of input.tenants) {
    if (!isLegacyHostedId(tenant.id)) continue;
    const login = tenant.id.slice("gh-".length);
    const started = journal.get(tenant.id);
    const mapped = input.map?.get(tenant.id);
    if (started && mapped !== undefined && mapped !== started.installationId) {
      plan.skips.push({
        what: tenant.id,
        reason: `an earlier run started moving it to ${started.tenantId} (installation ${started.installationId}), not installation ${mapped}; --forget ${tenant.id} first to map it anew`,
      });
      continue;
    }
    if (started && existing.has(started.tenantId) && !started.targetWritten) {
      plan.skips.push({
        what: tenant.id,
        reason: `an earlier run started moving it, but ${started.tenantId} exists and that run did not make it; remove one of the two by hand, or --forget ${tenant.id}`,
      });
      continue;
    }
    if (started) {
      // A run moved part of it: finish that move, whatever the login names now.
      const installation = byInstallation.get(started.installationId);
      const accountId = hostedAccountId(started.tenantId)!;
      plan.moves.push({
        legacyId: tenant.id,
        tenantId: started.tenantId,
        account: { id: accountId, login: installation?.account.login ?? tenant.name },
        installationId: started.installationId,
        how: "resume",
        evidence: installation ? evidenceOf(installation, tenant) : `installation ${started.installationId} is gone`,
      });
      taken.add(started.tenantId);
      continue;
    }
    let installation: Installation;
    let how: TenantMove["how"];
    if (mapped !== undefined) {
      const found = byInstallation.get(mapped);
      if (!found) {
        plan.skips.push({ what: tenant.id, reason: `--map names installation ${mapped}, which the App does not have` });
        continue;
      }
      installation = found;
      how = "map";
    } else if (plan.doubts.length) {
      plan.skips.push({ what: tenant.id, reason: `auto-mapping is off for this run (see the doubt lines); check it and map it with --map ${tenant.id}=<installation id>` });
      continue;
    } else {
      const found = autoMap(tenant, login, input, waiting);
      if (typeof found === "string") {
        plan.skips.push({ what: tenant.id, reason: `${found}; check it and map it with --map ${tenant.id}=<installation id>` });
        continue;
      }
      installation = found;
      how = "login";
    }
    const account = { id: installation.account.id, login: installation.account.login };
    const tenantId = `gh-${account.id}`;
    if (existing.has(tenantId) || taken.has(tenantId)) {
      plan.skips.push({ what: tenant.id, reason: `${tenantId} exists already; remove one of the two by hand` });
      continue;
    }
    taken.add(tenantId);
    plan.moves.push({ legacyId: tenant.id, tenantId, account, installationId: installation.id, how, evidence: evidenceOf(installation, tenant) });
  }

  // Rows sharing an installation: keep the one with its login now, else the newest.
  const rowsByInstallation = new Map<number, LegacyWaitlistRow[]>();
  for (const row of input.waitlist) {
    if (row.accountId) continue;
    rowsByInstallation.set(row.installationId, [...(rowsByInstallation.get(row.installationId) ?? []), row]);
  }
  const withId = new Map(input.waitlist.filter((w) => w.accountId).map((w) => [w.accountId!, w]));
  for (const [installationId, rows] of rowsByInstallation) {
    const installation = byInstallation.get(installationId);
    if (!installation) {
      for (const row of rows) {
        plan.skips.push({ what: `waitlist ${row.login}`, reason: `installation ${installationId} is gone; it admits nobody (remove the row in the console)` });
      }
      continue;
    }
    const keep = rows.find((r) => lower(r.login) === lower(installation.account.login)) ??
      [...rows].sort((a, b) => String(b.createdAt ?? "").localeCompare(String(a.createdAt ?? "")))[0]!;
    const other = withId.get(installation.account.id);
    for (const row of rows) {
      if (row !== keep || other) {
        const reason = other
          ? `account ${installation.account.id} already waits as ${other.login}`
          : `installation ${installationId} waits as ${keep.login} too`;
        plan.waitlistDrops.push({ login: row.login, installationId, reason });
      } else {
        plan.waitlist.push({ login: row.login, installationId, accountId: installation.account.id });
      }
    }
  }

  for (const invite of input.invites) {
    if (invite.accountId) continue;
    plan.skips.push({
      what: `invite ${invite.login}`,
      reason: "made before ids, it names a login, which may belong to another account by now: it admits nobody; uninvite it and invite again in the console (which records the id)",
    });
  }
  return plan;
}

/**
 * Signs of a rename anywhere in the run, each of which turns auto-mapping
 * off: a legacy tenant (not journaled) whose login no installation has, and
 * an installation off the waitlist that matches no tenant by login, by
 * account id (`gh-<id>`), by `--map` or by the journal.
 */
function renameDoubts(input: {
  tenants: Tenant[];
  waitlist: LegacyWaitlistRow[];
  installations: Installation[];
  journal?: JournalEntry[];
  map?: Map<string, number>;
}): string[] {
  const doubts: string[] = [];
  const journaled = new Set((input.journal ?? []).map((j) => j.legacyId));
  const logins = new Set(input.installations.map((i) => lower(i.account.login)));
  const legacy = input.tenants.filter((t) => isLegacyHostedId(t.id) && !journaled.has(t.id));
  for (const t of legacy) {
    if (!logins.has(t.id.slice("gh-".length))) doubts.push(`${t.id}: no installation has login ${t.id.slice("gh-".length)} now (a rename, or an uninstall)`);
  }
  // A login may be all digits: its legacy tenant then reads as an account
  // id, and the relay would give it to that account. A tenant made by the
  // relay that keys on ids is named after a login, never after its own id.
  for (const t of input.tenants) {
    if (hostedAccountId(t.id) !== null && t.name === t.id.slice("gh-".length)) {
      doubts.push(`${t.id}: named ${t.name}, its own number: the legacy tenant of an all-digit login? Check it, and move or remove it by hand`);
    }
  }
  const tenantIds = new Set(input.tenants.map((t) => t.id));
  const legacyLogins = new Set(legacy.map((t) => t.id.slice("gh-".length)));
  const claimed = new Set([...(input.map?.values() ?? []), ...(input.journal ?? []).map((j) => j.installationId)]);
  const waiting = new Set(input.waitlist.map((w) => w.installationId));
  for (const i of input.installations) {
    if (waiting.has(i.id) || claimed.has(i.id) || tenantIds.has(`gh-${i.account.id}`) || legacyLogins.has(lower(i.account.login))) continue;
    doubts.push(`installation ${i.id} (account ${i.account.login} id ${i.account.id}) matches no tenant and is not waiting (a rename, or a tenant removed while installed)`);
  }
  return doubts;
}

/** The one installation a tenant maps to by its login, or why there is none. */
function autoMap(
  tenant: Tenant,
  login: string,
  input: { installations: Installation[]; accounts: Map<number, AccountFacts>; signIns?: SignIn[] },
  waiting: Set<number>,
): Installation | string {
  const created = tenant.createdAt ? Date.parse(tenant.createdAt) : NaN;
  if (!Number.isFinite(created)) return "the tenant has no creation time";
  const sameLogin = input.installations.filter((i) => lower(i.account.login) === login);
  if (sameLogin.length === 0) return "no installation has this login now (the account renamed, or uninstalled)";
  if (sameLogin.length > 1) return `${sameLogin.length} installations have this login (${sameLogin.map((i) => i.id).join(", ")})`;
  const installation = sameLogin[0]!;
  const what = `installation ${installation.id} (account id ${installation.account.id})`;
  if (!(Date.parse(installation.created_at) <= created + CREATED_SLACK_MS)) {
    return `${what} was made ${installation.created_at}, after the tenant (${tenant.createdAt}): the login may belong to another account now`;
  }
  const facts = input.accounts.get(installation.account.id);
  const accountCreated = facts ? Date.parse(facts.createdAt) : NaN;
  if (!Number.isFinite(accountCreated)) return `GitHub did not say when account ${installation.account.id} was made`;
  if (accountCreated > created) {
    return `account ${installation.account.id} was made ${facts!.createdAt}, after the tenant (${tenant.createdAt})`;
  }
  if (waiting.has(installation.id)) return `${what} is on the waitlist, so it was never admitted as this tenant`;
  const others = (input.signIns ?? []).filter((s) => lower(s.username) === login && s.userId !== installation.account.id);
  if (others.length) {
    return `the console saw login ${login} signed in as user id ${[...new Set(others.map((s) => s.userId))].join(", ")}, not ${installation.account.id}`;
  }
  return installation;
}

/** One line per planned change and skip, for the dry run and the log. */
export function describePlan(plan: MigrationPlan): string[] {
  const by = { login: "by login", map: "by --map", resume: "finishing an earlier run" } as const;
  return [
    ...plan.doubts.map((d) => `doubt ${d}`),
    ...(plan.doubts.length ? ["doubt: so no tenant is mapped by its login in this run; give every one --map"] : []),
    ...plan.moves.map((m) => `move ${m.legacyId} -> ${m.tenantId} (${by[m.how]}; ${m.evidence})`),
    ...plan.finished.map((j) => `finished ${j.legacyId} -> ${j.tenantId}: clear its journal entry`),
    ...plan.waitlist.map((w) => `waitlist ${w.login}: account id ${w.accountId} (installation ${w.installationId})`),
    ...plan.waitlistDrops.map((w) => `waitlist ${w.login}: drop the row (${w.reason})`),
    ...plan.skips.map((s) => `skip ${s.what}: ${s.reason}`),
  ];
}

/** How many changes `plan` makes. */
export function planChanges(plan: MigrationPlan): number {
  return plan.moves.length + plan.finished.length + plan.waitlist.length + plan.waitlistDrops.length;
}

export type ApplyDeps = {
  store: TenantStore;
  secrets: SecretStore;
  app: HostedApp;
  /** Record a move before any of it is written. */
  journalStart(entry: JournalEntry): Promise<void>;
  /** Record that the run wrote the move's `gh-<id>` tenant. */
  journalTargetWritten(legacyId: string): Promise<void>;
  /** Clear a move's entry once the legacy tenant is gone. */
  journalEnd(legacyId: string): Promise<void>;
  /** Give a waitlist row from before ids its account id. */
  fixWaitlist(fix: WaitlistFix): Promise<void>;
  /** Delete a waitlist row from before ids. */
  dropWaitlist(drop: WaitlistDrop): Promise<void>;
  /**
   * Revoke every token with one of `labels` on each SlopKit runtime, and the
   * ids given; returns what it revoked, as `<runtime>:<token id>`. Throws
   * when a runtime cannot be asked, which stops the run before the tenant is
   * removed.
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

/**
 * Do what `plan` says. Each tenant is moved whole before the next, in this
 * order: journal, new tenant, revoke, delete paths, remove the legacy
 * tenant, clear the journal. Every step can run twice; the first that throws
 * stops the run, and running it again finishes from the journal.
 */
export async function applyMigration(plan: MigrationPlan, deps: ApplyDeps): Promise<void> {
  const { store, secrets } = deps;
  const log = deps.log ?? console.log;
  if (!secrets.put || !secrets.remove) throw new Error("the migration needs OpenBao to write and delete (BAO_ADDR, BAO_TOKEN)");
  for (const done of plan.finished) {
    await deps.journalEnd(done.legacyId);
    log(`finished ${done.legacyId} -> ${done.tenantId}`);
  }
  for (const move of plan.moves) {
    const tenants = new Map((await store.list()).map((t) => [t.id, t]));
    const legacy = tenants.get(move.legacyId);
    if (!legacy) {
      log(`skip ${move.legacyId}: gone since the plan was made`);
      continue;
    }
    if (move.how !== "resume" && tenants.has(move.tenantId)) {
      throw new Error(`${move.tenantId} appeared since the plan was made; is the relay still running? Nothing of ${move.legacyId} was written`);
    }
    await deps.journalStart({ legacyId: move.legacyId, tenantId: move.tenantId, installationId: move.installationId });
    if (!tenants.has(move.tenantId)) await store.putTenant({ id: move.tenantId, name: move.account.login, defaultRuntime: null });
    await deps.journalTargetWritten(move.legacyId);
    await store.putConnection(hostedConnection(move.account, deps.app));
    for (const runtime of legacy.runtimes) {
      let tokenRef = runtime.tokenRef;
      if (runtime.name === OWN_RUNTIME && runtime.tokenRef === ownRuntimeRef(move.legacyId)) {
        tokenRef = ownRuntimeRef(move.tenantId);
        // A rerun finds it copied, and the legacy path maybe deleted.
        if (!(await secrets.get(tokenRef).catch(() => null))) {
          const value = await secrets.get(runtime.tokenRef);
          if (!value) throw new Error(`${move.legacyId}: ${runtime.tokenRef} is empty; set the runtime again after the move`);
          await secrets.put(tokenRef, value);
        }
      }
      await store.putRuntime(move.tenantId, { ...runtime, tokenRef });
    }
    await store.putTenant({ id: move.tenantId, name: move.account.login, defaultRuntime: legacy.defaultRuntime ?? null });
    if (legacy.suspended) await store.setSuspended(move.tenantId, true);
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
    // Last: until here a rerun finds the legacy tenant and its journal entry.
    await store.removeTenant(move.legacyId);
    await deps.journalEnd(move.legacyId);
    log(`moved ${move.legacyId} -> ${move.tenantId}; revoked ${revoked.length ? revoked.join(", ") : "no tokens"}; deleted ${paths.length + 1} OpenBao paths`);
  }
  for (const fix of plan.waitlist) {
    await deps.fixWaitlist(fix);
    log(`waitlist ${fix.login}: account id ${fix.accountId}`);
  }
  for (const drop of plan.waitlistDrops) {
    await deps.dropWaitlist(drop);
    log(`waitlist ${drop.login}: dropped (${drop.reason})`);
  }
}
