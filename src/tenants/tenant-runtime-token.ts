/**
 * The runtime tokens a hosted tenant's handlers work with.
 *
 * The hosted relay serves every tenant from one runtime registration whose
 * `tokenRef` is that runtime's administrative token. A handler holding it
 * would create every tenant's sessions as the runtime's operator, so they
 * would share the operator's secrets, find each other's sessions by name and
 * reach them through the administrative fallbacks in `role-runtime.ts`. A
 * handler gets two tokens of its tenant's instead, minted once with the
 * administrative token and kept in OpenBao:
 *
 * - **session** (`label hosted/<tenantId>`; `session:create`, `acp`; Agency's
 *   agents): every role's `RIG_TOKEN_<ROLE>`, so creates, prompts and trigger
 *   POSTs (`triggerAuthHeaders`) belong to the tenant, whose tenant on the
 *   runtime is `label:hosted/<tenantId>`.
 * - **manage** (no scope; `manages: ["label:hosted/<tenantId>"]`): the
 *   handler's `RIG_RUNTIME_TOKEN`, for what `role-runtime.ts` sends on the
 *   administrative token (list, by-name, delete), and the operator's
 *   `session_stop` token. It reaches the tenant's sessions only, and creates,
 *   enters and prompts none.
 *
 * The administrative token never enters the handler env. Each token lives
 * `TENANT_TOKEN_TTL_MS` (30 days) and is replaced once less than
 * `TENANT_TOKEN_RENEW_MS` (10 days) is left: the new one is minted with
 * `replaces`, so the runtime hands it the old one's sessions and revokes the
 * old one. OpenBao keeps `{ token, id, expiresAt }` as JSON; a value from
 * before expiries (a bare token) is replaced at the next handler build.
 * Revoking a token (`rig token revoke <id>`) and deleting its OpenBao path
 * mints a new one at the next build, without the old one's sessions.
 *
 * Renewal has one writer across relay replicas. A replica first claims the
 * path with a check-and-set write on its OpenBao version (the record plus
 * `claim.until`, `RENEW_CLAIM_MS` ahead), mints only if that write wins, and
 * stores the new token with a check-and-set on the claim's version. A
 * replica that loses the claim, or whose mint fails (the other replica's
 * `replaces` revoked the old token first), reads the path again and takes
 * what the winner stored. A store without versions (tests, one replica)
 * keeps the in-process guard only.
 */
import { errorMessage } from "../errors.ts";
import { ALL_KIT_ROLES } from "../roles.ts";
import { mintRigToken } from "../runtime/rig-mint.ts";
import { roleAgentName } from "../runtime/rig-tokens.ts";
import { sleep } from "../util/timeout.ts";
import { isSecretConflict, type SecretStore } from "./secrets.ts";
import type { RuntimeRegistration } from "./types.ts";

/** What the session token may do: create and prompt, nothing else. */
export const TENANT_SESSION_SCOPES = ["session:create", "acp"] as const;

/** The runtime label a hosted tenant's sessions belong to. */
export function tenantRuntimeLabel(tenantId: string): string {
  // The label is a tenant key on the runtime (`label:<label>`), so it must
  // stay clear of the grant syntax (`|=;,@`) and whitespace.
  if (!/^[A-Za-z0-9._-]{1,100}$/.test(tenantId)) {
    throw new Error(`tenant id ${JSON.stringify(tenantId)} cannot name a runtime label`);
  }
  return `hosted/${tenantId}`;
}

/** A tenant's session-name namespace on a shared runtime (`session-namespace.ts`). */
export function tenantNamespace(tenantId: string): string {
  tenantRuntimeLabel(tenantId);
  const ns = tenantId.toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 63);
  if (!/^[a-z0-9]/.test(ns)) throw new Error(`tenant id ${JSON.stringify(tenantId)} cannot name a namespace`);
  return ns;
}

/** Where a tenant's two tokens for one runtime are kept. */
export function tenantRuntimeRefs(
  tenantId: string,
  runtimeName: string,
): { session: string; manage: string } {
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(runtimeName)) {
    throw new Error(`runtime name ${JSON.stringify(runtimeName)} cannot name a secret path`);
  }
  const base = `bao://tenant/${tenantId}/runtime/${runtimeName}`;
  return { session: `${base}/session#token`, manage: `${base}/manage#token` };
}

export type TenantRuntimeTokens = {
  label: string;
  session: string;
  manage: string;
};

/** How long a tenant token lives, and how much of it is left at renewal. */
export const TENANT_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const TENANT_TOKEN_RENEW_MS = 10 * 24 * 60 * 60 * 1000;

type StoredToken = { token: string; id?: string; expiresAt?: number };
/** A path's record: a token, a renewal claim, or both. */
type StoredRecord = Partial<StoredToken> & { claim?: { until: number } };

/** How long a renewal claim holds off the other replicas. */
export const RENEW_CLAIM_MS = 2 * 60 * 1000;
/** How long a replica waits for another's renewal before it gives up. */
const CLAIM_WAIT_TRIES = 10;
const CLAIM_WAIT_MS = 1000;

function parseRecord(raw: string | null): StoredRecord {
  if (!raw) return {};
  if (raw.trim().startsWith("{")) {
    try {
      const parsed = JSON.parse(raw) as StoredRecord;
      const until = Number(parsed.claim?.until);
      return {
        ...(typeof parsed.token === "string" && parsed.token ? { token: parsed.token } : {}),
        ...(typeof parsed.id === "string" ? { id: parsed.id } : {}),
        ...(typeof parsed.expiresAt === "number" ? { expiresAt: parsed.expiresAt } : {}),
        ...(Number.isFinite(until) ? { claim: { until } } : {}),
      };
    } catch {
      // A bare token that happens to start with a brace.
    }
  }
  return { token: raw.trim() };
}

/** What OpenBao holds at a token path: JSON, or a bare token from before. */
export function parseStoredToken(raw: string | null): StoredToken | null {
  if (!raw) return null;
  if (raw.trim().startsWith("{")) {
    try {
      const parsed = JSON.parse(raw) as Partial<StoredToken>;
      if (typeof parsed.token === "string" && parsed.token) {
        return {
          token: parsed.token,
          ...(typeof parsed.id === "string" ? { id: parsed.id } : {}),
          ...(typeof parsed.expiresAt === "number" ? { expiresAt: parsed.expiresAt } : {}),
        };
      }
    } catch {
      // A bare token that happens to start with a brace: read it as one.
    }
  }
  return { token: raw.trim() };
}

/** One mint at a time per path: two first webhooks must not mint twice. */
const pending = new Map<string, Promise<string>>();

type Mint = (replaces: string | undefined) => Promise<{ id: string; token: string }>;
type Clock = { now: () => number; sleep: (ms: number) => Promise<void> };

const isFresh = (r: StoredRecord, now: number) =>
  !!r.token && r.expiresAt !== undefined && r.expiresAt - now > TENANT_TOKEN_RENEW_MS;
const isValid = (r: StoredRecord, now: number) => !!r.token && (r.expiresAt ?? Infinity) > now;

async function stored(secrets: SecretStore, ref: string, mint: Mint, clock: Clock): Promise<string> {
  const versioned = secrets.versioned?.bind(secrets);
  const first = versioned
    ? await versioned(ref)
    : { value: await secrets.get(ref), version: 0 };
  const existing = parseRecord(first.value);
  if (isFresh(existing, clock.now())) return existing.token!;
  const running = pending.get(ref);
  if (running) return await running;
  const put = secrets.put?.bind(secrets);
  if (!put) {
    // A store that cannot write keeps what it has until it expires.
    if (isValid(existing, clock.now())) return existing.token!;
    throw new Error(`${ref}: the secret store cannot write`);
  }
  const task = versioned
    ? renewSingleWriter(ref, mint, clock, put, versioned, existing, first.version)
    : renewInProcess(ref, mint, clock, put, existing);
  pending.set(ref, task);
  try {
    return await task;
  } finally {
    pending.delete(ref);
  }
}

function record(minted: { id: string; token: string }, now: number): string {
  const value: StoredToken = { token: minted.token, id: minted.id, expiresAt: now + TENANT_TOKEN_TTL_MS };
  return JSON.stringify(value);
}

/** A store without versions: one writer per process, as before. */
async function renewInProcess(
  ref: string, mint: Mint, clock: Clock,
  put: NonNullable<SecretStore["put"]>, existing: StoredRecord,
): Promise<string> {
  try {
    const minted = await mint(existing.token);
    await put(ref, record(minted, clock.now()));
    console.log(`relay: tenant runtime token ${ref} ${existing.token ? "renewed" : "minted"} id=${minted.id}`);
    return minted.token;
  } catch (err) {
    // A renewal that fails keeps the current token while it is valid.
    if (isValid(existing, clock.now())) {
      console.error(`relay: ${ref} not renewed: ${errorMessage(err)}`);
      return existing.token!;
    }
    throw err;
  }
}

async function renewSingleWriter(
  ref: string, mint: Mint, clock: Clock,
  put: NonNullable<SecretStore["put"]>,
  versioned: NonNullable<SecretStore["versioned"]>,
  existing: StoredRecord, version: number,
): Promise<string> {
  /**
   * What the winner stored. While its claim holds, the old token is about to
   * be revoked by its `replaces`, so wait for the new one; take the old one
   * only once the claim is gone (the winner's mint failed) or the wait ran out.
   */
  const winners = async (): Promise<string> => {
    for (let i = 0; ; i++) {
      const now = clock.now();
      const again = parseRecord((await versioned(ref)).value);
      if (isFresh(again, now)) return again.token!;
      const claimed = (again.claim?.until ?? 0) > now;
      if ((!claimed || i >= CLAIM_WAIT_TRIES) && isValid(again, now)) return again.token!;
      if (!claimed || i >= CLAIM_WAIT_TRIES) {
        throw new Error(`${ref}: another relay replica holds the renewal and no valid token is stored yet`);
      }
      await clock.sleep(CLAIM_WAIT_MS);
    }
  };
  const now = clock.now();
  if ((existing.claim?.until ?? 0) > now) return await winners();
  const claim: StoredRecord = {
    ...(existing.token ? { token: existing.token } : {}),
    ...(existing.id ? { id: existing.id } : {}),
    ...(existing.expiresAt !== undefined ? { expiresAt: existing.expiresAt } : {}),
    claim: { until: now + RENEW_CLAIM_MS },
  };
  try {
    await put(ref, JSON.stringify(claim), { cas: version });
  } catch (err) {
    if (isSecretConflict(err)) return await winners();
    throw err;
  }
  let minted: { id: string; token: string };
  try {
    minted = await mint(existing.token);
  } catch (err) {
    // Give the claim back, so the next build tries again at once.
    const back = { ...claim };
    delete back.claim;
    if (back.token) await put(ref, JSON.stringify(back), { cas: version + 1 }).catch(() => {});
    if (isValid(existing, clock.now())) {
      console.error(`relay: ${ref} not renewed: ${errorMessage(err)}`);
      return existing.token!;
    }
    throw err;
  }
  try {
    await put(ref, record(minted, clock.now()), { cas: version + 1 });
  } catch (err) {
    if (!isSecretConflict(err)) throw err;
    // The claim ran out under a slow mint and another replica took over: its
    // token is the one stored, and this one is left to expire.
    console.error(`relay: ${ref}: renewal claim lost; token ${minted.id} is not stored`);
    return await winners();
  }
  console.log(`relay: tenant runtime token ${ref} ${existing.token ? "renewed" : "minted"} id=${minted.id}`);
  return minted.token;
}

/**
 * The tenant's tokens for `runtime`, minting (with the runtime's
 * administrative `tokenRef`) and storing the ones not stored yet. Throws when
 * a token can be neither read nor minted: a handler then has no runtime token
 * rather than the administrative one.
 */
export async function tenantRuntimeTokens(opts: {
  tenantId: string;
  runtime: RuntimeRegistration;
  secrets: SecretStore;
  fetchFn?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): Promise<TenantRuntimeTokens> {
  const { tenantId, runtime, secrets } = opts;
  const clock: Clock = {
    now: opts.now ?? Date.now,
    sleep: opts.sleep ?? sleep,
  };
  const label = tenantRuntimeLabel(tenantId);
  const refs = tenantRuntimeRefs(tenantId, runtime.name);
  const admin = async () => {
    const token = await secrets.get(runtime.tokenRef);
    if (!token) throw new Error(`${runtime.name}: ${runtime.tokenRef} is unset`);
    return token;
  };
  const common = (replaces: string | undefined) => ({
    ttlMs: TENANT_TOKEN_TTL_MS,
    copyBag: false,
    ...(replaces ? { replaces } : {}),
  });
  const session = await stored(secrets, refs.session, async (replaces) =>
    await mintRigToken(runtime.url, await admin(), {
      label,
      scopes: [...TENANT_SESSION_SCOPES],
      agents: ALL_KIT_ROLES.map(roleAgentName),
      ...common(replaces),
    }, opts.fetchFn), clock);
  const manage = await stored(secrets, refs.manage, async (replaces) =>
    await mintRigToken(runtime.url, await admin(), {
      label: `${label}/manage`,
      scopes: [],
      manages: [`label:${label}`],
      ...common(replaces),
    }, opts.fetchFn), clock);
  return { label, session, manage };
}
