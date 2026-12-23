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
 */
import { ALL_KIT_ROLES } from "../roles.ts";
import { mintRigToken } from "../runtime/rig-mint.ts";
import { roleAgentName } from "../runtime/rig-tokens.ts";
import type { SecretStore } from "./secrets.ts";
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

async function stored(
  secrets: SecretStore,
  ref: string,
  mint: (replaces: string | undefined) => Promise<{ id: string; token: string }>,
  now: () => number,
): Promise<string> {
  const existing = parseStoredToken(await secrets.get(ref));
  const fresh = existing?.expiresAt !== undefined &&
    existing.expiresAt - now() > TENANT_TOKEN_RENEW_MS;
  if (existing && fresh) return existing.token;
  const running = pending.get(ref);
  if (running) return await running;
  const put = secrets.put?.bind(secrets);
  if (!put) {
    // A store that cannot write keeps what it has until it expires.
    if (existing && (existing.expiresAt ?? Infinity) > now()) return existing.token;
    throw new Error(`${ref}: the secret store cannot write`);
  }
  const task = (async () => {
    const minted = await mint(existing?.token);
    const value: StoredToken = {
      token: minted.token,
      id: minted.id,
      expiresAt: now() + TENANT_TOKEN_TTL_MS,
    };
    await put(ref, JSON.stringify(value));
    console.log(`relay: tenant runtime token ${ref} ${existing ? "renewed" : "minted"} id=${minted.id}`);
    return minted.token;
  })();
  pending.set(ref, task);
  try {
    return await task;
  } catch (err) {
    // A renewal that fails keeps the current token while it is valid.
    if (existing && (existing.expiresAt ?? 0) > now()) {
      console.error(`relay: ${ref} not renewed: ${(err as Error).message}`);
      return existing.token;
    }
    throw err;
  } finally {
    pending.delete(ref);
  }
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
}): Promise<TenantRuntimeTokens> {
  const { tenantId, runtime, secrets } = opts;
  const now = opts.now ?? Date.now;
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
    }, opts.fetchFn), now);
  const manage = await stored(secrets, refs.manage, async (replaces) =>
    await mintRigToken(runtime.url, await admin(), {
      label: `${label}/manage`,
      scopes: [],
      manages: [`label:${label}`],
      ...common(replaces),
    }, opts.fetchFn), now);
  return { label, session, manage };
}
