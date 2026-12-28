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
 *   enters, creates or prompts nothing; one per operator session, for a
 *   day, refreshed on each wake (`mintOperatorControlToken`,
 *   `refreshOperatorControlToken`);
 * - a hosted tenant's relay handlers get one runtime token per tenant, sent as
 *   the trigger `Authorization: Bearer` so the tenant's sessions belong to it
 *   (`src/tenants/tenant-runtime-token.ts`).
 */

import { errorMessage } from "../errors.ts";
import { CONTROL_TOKEN_UPLOAD } from "./session-control.ts";

/** What `POST /v1/tokens` takes (the fields the relay uses). */
export type MintRequest = {
  label: string;
  scopes: string[];
  agents?: string[];
  /** Tenants whose sessions the token manages (administrative minter only). */
  manages?: string[];
  ttlMs?: number;
  copyBag?: boolean;
  /** A token this one replaces (administrative minter only): its sessions move over. */
  replaces?: string;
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

const HOUR_MS = 60 * 60 * 1000;

/**
 * How long an operator session's control token lives. The relay mints a fresh
 * one each time it wakes the session (`refreshOperatorControlToken`), so a
 * session in use always holds a live one and a token read out of a session
 * stops working a day later.
 */
export const OPERATOR_CONTROL_TTL_MS = 24 * HOUR_MS;

/** The label of the control token minted for operator session `session`. */
export function operatorControlLabel(session?: string): string {
  return session ? `agency/operator-control/${session}` : "agency/operator-control";
}

/**
 * A token for operator session `session`'s `session_stop`: it manages its
 * tenant's role sessions (`operatorControlTenant`) and nothing else, lives
 * `OPERATOR_CONTROL_TTL_MS`, and is labelled with the session's name, so the
 * runtime's token list says which session holds which. One per call; its id
 * (the JWT's jti, what `rig token revoke` takes) is logged. Minted with the
 * administrative `RIG_RUNTIME_TOKEN` the caller holds; `undefined` (and a log
 * line) when the runtime is not configured or refuses, so the session starts
 * and `session_stop` answers "runtime client not configured".
 *
 * A managing token cannot also be bound to one session (Rig refuses `manages`
 * on a session-bound token), so "bound to the session" is the label and the
 * per-session mint, not a runtime check.
 */
export async function mintOperatorControlToken(
  env: NodeJS.ProcessEnv = process.env,
  fetchFn: typeof fetch = fetch,
  session?: string,
): Promise<string | undefined> {
  return (await mintOperatorControl(env, fetchFn, session))?.token;
}

/**
 * When a refresh is skipped: while the token the relay last handed operator
 * session `<runtime url> <label>` has more than this left, a wake or a
 * subscription hit mints nothing, so a burst of hits mints one token, not one
 * each (every mint is a record on the runtime until it expires).
 */
export const OPERATOR_CONTROL_REFRESH_BELOW_MS = 12 * HOUR_MS;

/** Expiry of the control token last minted per `<runtime url> <label>`, in this process. */
const controlExpiry = new Map<string, number>();

/** Forget which control tokens were minted (tests). */
export function resetOperatorControlCache(): void {
  controlExpiry.clear();
}

async function mintOperatorControl(
  env: NodeJS.ProcessEnv,
  fetchFn: typeof fetch,
  session?: string,
): Promise<{ token: string; minted: boolean } | undefined> {
  const url = (env.RIG_RUNTIME_URL || "").trim();
  // A hosted tenant's handler already holds its tenant's managing token
  // (`connectionEnv`, renewed there) and no administrative one to mint with.
  const premade = (env.KIT_RUNTIME_CONTROL_TOKEN || "").trim();
  if (url && premade) return { token: premade, minted: false };
  const admin = (env.RIG_RUNTIME_TOKEN || "").trim();
  if (!url || !admin) return undefined;
  const label = operatorControlLabel(session);
  try {
    const fresh = await mintRigToken(
      url,
      admin,
      {
        label,
        scopes: [],
        manages: [operatorControlTenant(env)],
        ttlMs: OPERATOR_CONTROL_TTL_MS,
        copyBag: false,
      },
      fetchFn,
    );
    console.log(`operator control token minted label=${label} id=${fresh.id}`);
    if (session) controlExpiry.set(`${url} ${label}`, Date.now() + OPERATOR_CONTROL_TTL_MS);
    return { token: fresh.token, minted: true };
  } catch (err) {
    console.error(`operator control token not minted: ${errorMessage(err)}`);
    return undefined;
  }
}

/**
 * Give a running operator session a fresh control token: mint one and upload
 * it to the session's `$HOME/uploads/kit/session-control-token`, which
 * `session_stop` reads before its create-time `KIT_SESSION_CONTROL_TOKEN`.
 * Rig has no route that changes a running session's env, and the upload route
 * takes the administrative token. Best effort: a failure is logged and the
 * session keeps the token it has until that one expires.
 *
 * Skipped (false) while the token this process last minted for the session
 * has more than `OPERATOR_CONTROL_REFRESH_BELOW_MS` left; a concurrent call
 * waits for nothing and skips too. Another replica or a restart mints at most
 * once more per window.
 */
export async function refreshOperatorControlToken(
  env: NodeJS.ProcessEnv,
  session: { id: string; name: string },
  fetchFn: typeof fetch = fetch,
): Promise<boolean> {
  const key = `${(env.RIG_RUNTIME_URL || "").trim()} ${operatorControlLabel(session.name)}`;
  const now = Date.now();
  if ((controlExpiry.get(key) ?? 0) - now > OPERATOR_CONTROL_REFRESH_BELOW_MS) return false;
  // Claim the window before the mint, so a burst mints once.
  const previous = controlExpiry.get(key);
  controlExpiry.set(key, now + OPERATOR_CONTROL_TTL_MS);
  const fresh = await mintOperatorControl(env, fetchFn, session.name);
  // A premade (hosted) token is the one the session was created with.
  if (!fresh?.minted) {
    if (previous === undefined) controlExpiry.delete(key);
    else controlExpiry.set(key, previous);
    return false;
  }
  const url = (env.RIG_RUNTIME_URL || "").trim().replace(/\/+$/, "");
  const admin = (env.RIG_RUNTIME_TOKEN || "").trim();
  try {
    const res = await fetchFn(
      `${url}/v1/sessions/${encodeURIComponent(session.id)}/files?path=${encodeURIComponent(CONTROL_TOKEN_UPLOAD)}`,
      {
        method: "POST",
        headers: { authorization: `Bearer ${admin}`, "content-type": "application/octet-stream" },
        body: fresh.token,
      },
    );
    if (!res.ok) throw new Error(`HTTP ${res.status} ${(await res.text()).slice(0, 200)}`);
    return true;
  } catch (err) {
    // Not in the session: the next hit tries again.
    if (previous === undefined) controlExpiry.delete(key);
    else controlExpiry.set(key, previous);
    console.error(`operator control token not refreshed for ${session.name}: ${errorMessage(err)}`);
    return false;
  }
}
