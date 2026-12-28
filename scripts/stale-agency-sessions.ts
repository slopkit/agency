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
 * A session is a candidate when its name is an Agency one (`agency-…`, or
 * a hosted tenant's namespaced `<tenant>.agency-…`) and either
 * no token created it (the runtime's operator, or a tokenless trigger), or
 * the JWT that did is revoked, unknown, or does not descend from a live
 * Agency root (`agency`) or a hosted tenant's (`hosted/<tenant>`). The shared
 * runtime also serves the hosted relay's tenants, whose sessions carry the
 * same `agency-` names: those are never listed, nor is a session an opaque
 * token created.
 *
 * A candidate is stuck, and listed, only when the relay cannot reach it. A
 * role without `RIG_TOKEN_<ROLE>` (often the steward and the indexer) makes
 * its sessions with the administrative token, which reaches every session:
 * those are spared. For a role with one, the script asks the runtime for the
 * session's name with that token, as the relay would, and lists the session
 * only when the answer is 403 or 404. A hosted tenant's namespaced session is
 * always made with the tenant's own token, so one no token made is stuck.
 * Every row says why. Run it with the relay's `RIG_TOKEN_<ROLE>` values; with
 * none set, every bare-named candidate is spared. The default only lists;
 * deleting one ends its conversation, and the next mention starts the role
 * cold.
 *
 * Env: RIG_RUNTIME_URL; RIG_RUNTIME_TOKEN (the administrative token: only it
 * lists every session and token); the relay's RIG_TOKEN_<ROLE> values.
 */
import { errorMessage } from "../src/errors.ts";
import { roleOfSessionName, roleRigTokenVar } from "../src/runtime/rig-tokens.ts";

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

/** Agency-named sessions no live Agency or hosted root's tokens made: the candidates. */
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

/**
 * Whether the relay is locked out of a candidate session, and why. `probe`
 * answers the HTTP status of a by-name lookup with a role's token.
 */
export async function judge(
  session: SessionRow,
  env: NodeJS.ProcessEnv,
  probe: (name: string, roleToken: string) => Promise<number>,
): Promise<{ stuck: boolean; reason: string }> {
  const name = session.name ?? "";
  if (name.includes(".")) {
    return { stuck: true, reason: "a hosted tenant's session, which its relay makes with the tenant's token; no live tenant token made this one" };
  }
  const role = roleOfSessionName(name);
  if (!role) return { stuck: false, reason: "the name names no Agency role; check it by hand" };
  const variable = roleRigTokenVar(role);
  const roleToken = (env[variable] || "").trim();
  if (!roleToken) {
    return { stuck: false, reason: `${variable} is unset here: the relay makes ${role} sessions with the administrative token, which reaches this one` };
  }
  const status = await probe(name, roleToken);
  if (status === 403 || status === 404) {
    return { stuck: true, reason: `${variable} gets ${status} for this name: the relay can neither prompt nor replace it` };
  }
  if (status >= 200 && status < 300) return { stuck: false, reason: `${variable} reaches it (${status})` };
  throw new Error(`GET /v1/sessions/by-name/${name} with ${variable}: HTTP ${status}`);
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
  const candidates = staleSessions(sessions, tokens);
  const roots = rootLabels(tokens);
  /** The status the runtime gives `roleToken` for the session's name. */
  const probe = async (name: string, roleToken: string): Promise<number> =>
    (await fetchFn(`${baseUrl}/v1/sessions/by-name/${encodeURIComponent(name)}`, {
      headers: { authorization: `Bearer ${roleToken}` },
    })).status;
  const stale: SessionRow[] = [];
  for (const session of candidates) {
    const { stuck, reason } = await judge(session, env, probe);
    const row = `${session.id}\t${session.name}\t${session.status ?? "?"}\t${tenantOf(session, roots)}\t${reason}`;
    if (stuck) {
      stale.push(session);
      out(row);
    } else {
      err(`spared ${row}`);
    }
  }
  err(`${stale.length} stuck Agency session(s) of ${sessions.length} (${candidates.length - stale.length} candidate(s) spared)`);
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
    console.error(errorMessage(error));
    process.exit(1);
  });
}
