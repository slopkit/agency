/**
 * Minting Rig runtime tokens from the relay.
 *
 * The relay holds the runtime's administrative token, which no session may
 * hold: a session reads untrusted MR text, so anything in its env can be
 * printed. What a session needs from the runtime it gets as a token minted
 * for that need alone:
 *
 * - the operator's `session_stop` gets a token that manages the Agency
 *   tenant's sessions (`manages: ["label:agency"]`): it lists, reads, stops
 *   and deletes the sessions Agency's role tokens created, holds no scope, and
 *   enters, creates or prompts nothing (`mintOperatorControlToken`);
 * - a hosted tenant's relay handlers get one runtime token per tenant, sent as
 *   the trigger `Authorization: Bearer` so the tenant's sessions belong to it
 *   (`src/tenants/tenant-runtime-token.ts`).
 */

/** What `POST /v1/tokens` takes (the fields the relay uses). */
export type MintRequest = {
  label: string;
  scopes: string[];
  agents?: string[];
  /** Tenants whose sessions the token manages (administrative minter only). */
  manages?: string[];
  ttlMs?: number;
  copyBag?: boolean;
};

export type MintedToken = { id: string; token: string };

/** `POST <baseUrl>/v1/tokens` as `bearer`; throws with the runtime's answer. */
export async function mintRigToken(
  baseUrl: string,
  bearer: string,
  body: MintRequest,
  fetchFn: typeof fetch = fetch,
): Promise<MintedToken> {
  const res = await fetchFn(`${baseUrl.replace(/\/+$/, "")}/v1/tokens`, {
    method: "POST",
    headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`mint ${body.label}: ${res.status} ${text.slice(0, 200)}`);
  const minted = JSON.parse(text) as Partial<MintedToken>;
  if (!minted.token || !minted.id) throw new Error(`mint ${body.label}: no token in the answer`);
  return { id: minted.id, token: minted.token };
}

/** The label Agency's root token carries (`scripts/rig-child-tokens.ts`). */
export const AGENCY_TENANT = "label:agency";

/**
 * The tenant whose sessions an operator's control token manages: Agency's own
 * (`label:agency`), or on a hosted connection the label of that tenant's
 * runtime token (`KIT_RUNTIME_TENANT_LABEL`, set by `connectionEnv`), so one
 * tenant's operator never reaches another's sessions.
 */
export function operatorControlTenant(env: NodeJS.ProcessEnv): string {
  const label = (env.KIT_RUNTIME_TENANT_LABEL || "").trim();
  return label ? `label:${label}` : AGENCY_TENANT;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** How long an operator session's control token lives. */
export const OPERATOR_CONTROL_TTL_MS = 90 * DAY_MS;

/**
 * How long the relay hands the same control token to new operator sessions.
 * Every one of them may hold the same token (it manages the same tenant), and
 * minting per start would leave one token record per mention on the runtime.
 * A session created at the end of this window still has 60 days on it.
 */
export const OPERATOR_CONTROL_REUSE_MS = 30 * DAY_MS;

const minted = new Map<string, { token: string; at: number }>();

/** Forget the reused control tokens (tests). */
export function forgetOperatorControlTokens(): void {
  minted.clear();
}

/**
 * A token for operator sessions' `session_stop`: it manages its tenant's role
 * sessions (`operatorControlTenant`) and nothing else. One is reused for
 * `OPERATOR_CONTROL_REUSE_MS` per runtime and tenant. Minted with the administrative
 * `RIG_RUNTIME_TOKEN` the caller holds; `undefined` (and a log line) when the
 * runtime is not configured or refuses, so the session starts and
 * `session_stop` answers "runtime client not configured".
 */
export async function mintOperatorControlToken(
  env: NodeJS.ProcessEnv = process.env,
  fetchFn: typeof fetch = fetch,
  now: () => number = Date.now,
): Promise<string | undefined> {
  const url = (env.RIG_RUNTIME_URL || "").trim();
  // A hosted tenant's handler already holds its tenant's managing token
  // (`connectionEnv`) and no administrative one to mint with.
  const premade = (env.KIT_RUNTIME_CONTROL_TOKEN || "").trim();
  if (url && premade) return premade;
  const admin = (env.RIG_RUNTIME_TOKEN || "").trim();
  if (!url || !admin) return undefined;
  const tenant = operatorControlTenant(env);
  const key = `${url}\n${tenant}`;
  const reused = minted.get(key);
  if (reused && now() - reused.at < OPERATOR_CONTROL_REUSE_MS) return reused.token;
  try {
    const fresh = await mintRigToken(
      url,
      admin,
      {
        label: "agency/operator-control",
        scopes: [],
        manages: [tenant],
        ttlMs: OPERATOR_CONTROL_TTL_MS,
        copyBag: false,
      },
      fetchFn,
    );
    minted.set(key, { token: fresh.token, at: now() });
    return fresh.token;
  } catch (err) {
    console.error(`operator control token not minted: ${(err as Error).message}`);
    return undefined;
  }
}
