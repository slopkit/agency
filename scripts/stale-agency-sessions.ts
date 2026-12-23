#!/usr/bin/env node
/**
 * List, and on request delete, the Agency sessions no role token can reach.
 *
 * A session name is pinned to the token that created it. Sessions made before
 * a role had its child token (`scripts/rig-child-tokens.ts`) belong to the
 * runtime's operator or to a tokenless trigger, so the role's child token
 * cannot prompt, resume or replace them: a trigger for that name answers 403
 * and a create answers "name already exists". This finds them.
 *
 *   node scripts/stale-agency-sessions.ts            list them (the default)
 *   node scripts/stale-agency-sessions.ts --delete   delete them as well
 *
 * A session counts as stale when its name is an Agency one (`agency-…`, or
 * a hosted tenant's namespaced `<tenant>.agency-…`) and either
 * no token created it (the runtime's operator, or a tokenless trigger), or
 * the JWT that did is revoked, unknown, or does not descend from a live
 * Agency root (`agency`) or a hosted tenant's (`hosted/<tenant>`). The shared
 * runtime also serves the hosted relay's tenants, whose sessions carry the
 * same `agency-` names: those are never listed, nor is a session an opaque
 * token created. Each row names the session's tenant. The default only lists;
 * deleting one ends its conversation, and the next mention starts the role
 * cold.
 *
 * Env: RIG_RUNTIME_URL; RIG_RUNTIME_TOKEN (the administrative token: only it
 * lists every session and token).
 */

type SessionRow = {
  id: string;
  name?: string;
  agent?: string;
  status?: string;
  tokenJti?: string | null;
  creatorToken?: string | null;
  triggerKey?: string | null;
};

type TokenRow = { id: string; label: string; revoked?: boolean; parent?: string | null };

export type StaleIo = {
  fetch?: typeof fetch;
  out?: (line: string) => void;
  err?: (line: string) => void;
};

export const AGENCY_LABEL = "agency";
export const HOSTED_LABEL_PREFIX = "hosted/";

/** Whether a root token's label is Agency's or a hosted tenant's. */
function keptRoot(label: string): boolean {
  return label === AGENCY_LABEL || label.startsWith(HOSTED_LABEL_PREFIX);
}

/**
 * The label of the root each token's chain ends at, or null when a link is
 * revoked or missing (such a token's sessions are out of every role's reach).
 */
export function rootLabels(tokens: TokenRow[]): Map<string, string | null> {
  const byId = new Map(tokens.map((t) => [t.id, t]));
  const out = new Map<string, string | null>();
  for (const token of tokens) {
    let at: TokenRow | undefined = token;
    let label: string | null = null;
    for (let hops = 0; at && hops < 64; hops++) {
      if (at.revoked) break;
      if (!at.parent) {
        label = at.label;
        break;
      }
      at = byId.get(at.parent);
    }
    out.set(token.id, label);
  }
  return out;
}

/** Who a session belongs to, as the runtime keys its grants. */
export function tenantOf(session: SessionRow, roots: Map<string, string | null>): string {
  if (session.tokenJti) {
    const label = roots.get(session.tokenJti);
    return label ? `label:${label}` : `jwt:${session.tokenJti} (revoked or unknown)`;
  }
  if (session.creatorToken) return `token:${session.creatorToken}`;
  if (session.triggerKey) return `trigger:${session.triggerKey}`;
  return "operator";
}

/** An Agency session name, bare or in a tenant's namespace (`session-namespace.ts`). */
const AGENCY_NAME = /^(?:[a-z0-9][a-z0-9-]*\.)?agency-/;

/** Agency-named sessions no live Agency or hosted root's tokens reach. */
export function staleSessions(sessions: SessionRow[], tokens: TokenRow[]): SessionRow[] {
  const roots = rootLabels(tokens);
  return sessions.filter((s) => {
    if (!AGENCY_NAME.test(s.name ?? "")) return false;
    // An opaque token's session is its holder's, not Agency's to judge.
    if (!s.tokenJti) return !s.creatorToken;
    const label = roots.get(s.tokenJti);
    return !(label && keptRoot(label));
  });
}

export async function runStaleSessions(
  argv: string[],
  env: NodeJS.ProcessEnv,
  io: StaleIo = {},
): Promise<SessionRow[]> {
  const out = io.out ?? ((line: string) => console.log(line));
  const err = io.err ?? ((line: string) => console.error(line));
  const fetchFn = io.fetch ?? fetch;
  const unknown = argv.filter((arg) => arg !== "--delete");
  if (unknown.length) throw new Error(`unknown argument ${unknown[0]}`);
  const remove = argv.includes("--delete");
  const baseUrl = (env.RIG_RUNTIME_URL || "").trim().replace(/\/+$/, "");
  const token = (env.RIG_RUNTIME_TOKEN || "").trim();
  if (!baseUrl || !token) throw new Error("RIG_RUNTIME_URL and RIG_RUNTIME_TOKEN are required");
  const call = async (method: string, path: string): Promise<unknown> => {
    const res = await fetchFn(`${baseUrl}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}` },
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : null;
  };
  const { tokens = [] } = (await call("GET", "/v1/tokens")) as { tokens?: TokenRow[] };
  const { sessions = [] } = (await call("GET", "/v1/sessions")) as { sessions?: SessionRow[] };
  const stale = staleSessions(sessions, tokens);
  const roots = rootLabels(tokens);
  for (const session of stale) {
    out(`${session.id}\t${session.name}\t${session.status ?? "?"}\t${tenantOf(session, roots)}`);
  }
  err(`${stale.length} stale Agency session(s) of ${sessions.length}`);
  if (remove) {
    for (const session of stale) {
      await call("DELETE", `/v1/sessions/${encodeURIComponent(session.id)}`);
      err(`deleted ${session.id} ${session.name}`);
    }
  }
  return stale;
}

if (import.meta.main) {
  runStaleSessions(process.argv.slice(2), process.env).catch((error) => {
    console.error((error as Error).message);
    process.exit(1);
  });
}
