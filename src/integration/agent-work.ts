/**
 * Did the agent actually do anything?
 *
 * The integration test used to treat "a Rig session answered by-name" as
 * evidence a role ran. It is not: a session is created before the first turn,
 * so a runtime that accepted a wake and then did nothing still answers. This
 * module holds the decision as a pure function, `didWork`, and the one I/O
 * helper that can contradict it, `probeSessionTurns`.
 *
 * `didWork` is unit-tested; `probeSessionTurns` runs only in the integration
 * job, where a real Flue Postgres is reachable — faking one in a unit test
 * would test the fake. Its decision logic around a missing source is tested
 * with injected readers.
 *
 * Missing evidence never fails the caller: with no note, no commit and no
 * runtime configured, or a stream that cannot be read, the answer stays true
 * with a logged warning. The point is to stop counting a *known-empty* session
 * as work, not to invent a new way for the test to go red.
 */
import { Pool } from "pg";

import { flueConversationId } from "../agent-ci/conversation-id.ts";
import {
  streamEntriesSince,
  streamPathForConversation,
  type QueryFn,
} from "../tools/core/session-transcripts.ts";

export type AgentWorkEvidence = {
  /**
   * A non-system note authored by the role's `kit-*` identity that is not a
   * start note — an announcement is posted before the work it names.
   */
  note: boolean;
  /** A commit authored or committed by the role's `kit-*` identity. */
  commit: boolean;
  /**
   * `"none"` when the runtime is not configured (no `RIG_RUNTIME_URL`), which
   * means the session could not be asked; `"absent"` when it was asked and the
   * name is unknown; `"empty"` when it exists with no recorded turn; `"turns"`
   * when at least one turn ran.
   */
  session: "none" | "absent" | "empty" | "turns";
};

/**
 * A note or a commit is real work by itself, so either one settles it without
 * consulting the session. A session only matters when nothing else happened:
 * then an absent or empty session means no work, and a session with turns is
 * still the weaker signal, kept so a role that acts without leaving a trace on
 * the MR does not fail the test.
 *
 * `session: "none"` is the unchanged behaviour for callers with no runtime.
 */
export function didWork(evidence: AgentWorkEvidence): boolean {
  if (evidence.note || evidence.commit) return true;
  switch (evidence.session) {
    case "absent":
    case "empty":
      return false;
    case "turns":
    case "none":
      return true;
  }
}

export type SessionTurnProbe = {
  /** Rig runtime base URL; empty means no runtime configured. */
  runtimeUrl: string;
  runtimeToken: string;
  /** Flue Postgres DSN; empty means the durable stream cannot be read. */
  databaseUrl: string;
  /** `GET /v1/sessions/by-name/<name>` — true on a 2xx. */
  sessionExists?: (name: string) => Promise<boolean>;
  /** Injectable for tests; defaults to a fresh pool per call. */
  query?: QueryFn;
  log?: (line: string) => void;
};

export type SessionTurnResult = {
  session: "none" | "absent" | "empty" | "turns";
  /** True when no evidence source answered and the caller must treat it as work. */
  noEvidence: boolean;
};

async function rigSessionExists(
  base: string,
  token: string,
  name: string,
): Promise<boolean> {
  const res = await fetch(
    `${base.replace(/\/$/, "")}/v1/sessions/by-name/${encodeURIComponent(name)}`,
    { headers: { Authorization: `Bearer ${token}` } },
  );
  return res.ok;
}

/**
 * One pooled query function, and the `end` that releases it.
 *
 * The probe runs once per role against a test process that already holds its
 * own GitLab sockets; `max: 1` keeps it from adding connection pressure, and
 * the caller ends the pool in a `finally` so a failed probe cannot leak one.
 */
function pooledQuery(dsn: string): { query: QueryFn; end: () => Promise<void> } {
  const pool = new Pool({ connectionString: dsn, max: 1 });
  return {
    query: async (sql, params) => {
      const result = await pool.query(sql, params as never[]);
      return { rows: result.rows as Array<Record<string, unknown>> };
    },
    end: () => pool.end(),
  };
}

/**
 * Ask the runtime whether the session exists, then read its durable stream for
 * at least one assistant turn.
 *
 * The turn count is the relay's silent-wake reader (`streamEntriesSince` over
 * `flue_conversation_stream_batches`), not a second SQL query: one query means
 * the relay and this probe cannot disagree about what a turn is. It counts both
 * entry types a turn produces — assistant text and tool outcomes — so a session
 * that only ran tools is still evidence of work. It needs the
 * Flue conversation id, which the relay derives from the MR (global id) and the
 * role; the caller passes the same `mrId`.
 *
 * Any source that does not answer is reported as `noEvidence` rather than as
 * silence, so a missing DSN or a runtime outage prints a warning and leaves the
 * test's verdict alone.
 */
export async function probeSessionTurns(
  probe: SessionTurnProbe,
  opts: { name: string; agent: string; role: string; mrId: number },
): Promise<SessionTurnResult> {
  const log = probe.log ?? (() => {});
  const base = probe.runtimeUrl.trim();
  const token = probe.runtimeToken.trim();

  let exists = false;
  if (!base || !token) {
    log(`no runtime configured; no session evidence for ${opts.name}`);
    return { session: "none", noEvidence: true };
  }
  try {
    exists = probe.sessionExists
      ? await probe.sessionExists(opts.name)
      : await rigSessionExists(base, token, opts.name);
  } catch (error) {
    log(
      `session lookup failed for ${opts.name}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return { session: "none", noEvidence: true };
  }
  if (!exists) return { session: "absent", noEvidence: false };

  const dsn = probe.databaseUrl.trim();
  const pooled = probe.query ? undefined : dsn ? pooledQuery(dsn) : undefined;
  const query = probe.query ?? pooled?.query;
  if (!query) {
    log(`no evidence source for ${opts.name}; treating as worked`);
    return { session: "turns", noEvidence: true };
  }

  try {
    const path = streamPathForConversation(
      opts.agent,
      flueConversationId({ mrId: opts.mrId, role: opts.role }),
    );
    const turns = await streamEntriesSince(query, path, "1970-01-01T00:00:00Z");
    if (turns === null) {
      log(`no evidence source for ${opts.name}; treating as worked`);
      return { session: "turns", noEvidence: true };
    }
    return { session: turns > 0 ? "turns" : "empty", noEvidence: false };
  } finally {
    await pooled?.end();
  }
}
