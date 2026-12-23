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
 * A session counts as stale when its name starts with `agency-` and it was not
 * created by a live token labelled `agency` or `agency/<role>`. Deleting one
 * ends its conversation: the next mention starts the role cold.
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

type TokenRow = { id: string; label: string; revoked?: boolean };

export type StaleIo = {
  fetch?: typeof fetch;
  out?: (line: string) => void;
  err?: (line: string) => void;
};

export const AGENCY_LABEL = "agency";

/** The live tokens Agency's roles create their sessions with. */
export function agencyTokenIds(tokens: TokenRow[]): Set<string> {
  return new Set(
    tokens
      .filter((t) => !t.revoked)
      .filter((t) => t.label === AGENCY_LABEL || t.label.startsWith(`${AGENCY_LABEL}/`))
      .map((t) => t.id),
  );
}

/** Agency-named sessions whose creator is none of `live`. */
export function staleSessions(sessions: SessionRow[], live: Set<string>): SessionRow[] {
  return sessions.filter(
    (s) => (s.name ?? "").startsWith("agency-") && !(s.tokenJti && live.has(s.tokenJti)),
  );
}

function ownerOf(session: SessionRow): string {
  if (session.tokenJti) return `token ${session.tokenJti} (revoked or not Agency's)`;
  if (session.creatorToken) return "an opaque token";
  if (session.triggerKey) return `tokenless trigger ${session.triggerKey}`;
  return "the runtime's operator";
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
  const stale = staleSessions(sessions, agencyTokenIds(tokens));
  for (const session of stale) {
    out(`${session.id}\t${session.name}\t${session.status ?? "?"}\t${ownerOf(session)}`);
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
