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
 * The administrative token never enters the handler env. Neither token
 * expires (an administrative minter's tokens need not); revoking one (`rig
 * token revoke <id>`) and deleting its OpenBao path mints a new one at the
 * next handler build. The sessions the old one created are then out of reach.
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

/** One mint at a time per path: two first webhooks must not mint twice. */
const pending = new Map<string, Promise<string>>();

async function stored(
  secrets: SecretStore,
  ref: string,
  mint: () => Promise<string>,
): Promise<string> {
  const existing = await secrets.get(ref);
  if (existing) return existing;
  const running = pending.get(ref);
  if (running) return await running;
  const put = secrets.put?.bind(secrets);
  if (!put) throw new Error(`${ref}: the secret store cannot write`);
  const task = (async () => {
    const value = await mint();
    await put(ref, value);
    return value;
  })();
  pending.set(ref, task);
  try {
    return await task;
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
}): Promise<TenantRuntimeTokens> {
  const { tenantId, runtime, secrets } = opts;
  const label = tenantRuntimeLabel(tenantId);
  const refs = tenantRuntimeRefs(tenantId, runtime.name);
  const admin = async () => {
    const token = await secrets.get(runtime.tokenRef);
    if (!token) throw new Error(`${runtime.name}: ${runtime.tokenRef} is unset`);
    return token;
  };
  const session = await stored(secrets, refs.session, async () =>
    (await mintRigToken(runtime.url, await admin(), {
      label,
      scopes: [...TENANT_SESSION_SCOPES],
      agents: ALL_KIT_ROLES.map(roleAgentName),
      copyBag: false,
    }, opts.fetchFn)).token);
  const manage = await stored(secrets, refs.manage, async () =>
    (await mintRigToken(runtime.url, await admin(), {
      label: `${label}/manage`,
      scopes: [],
      manages: [`label:${label}`],
      copyBag: false,
    }, opts.fetchFn)).token);
  return { label, session, manage };
}
