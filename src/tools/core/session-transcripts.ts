/**
 * Flue-free session-transcripts body. The Flue wrapper lives in
 * `src/tools/session-transcripts.ts` and re-exports `collectTranscriptSummary`.
 */
import { Pool } from "pg";

import type { ToolContext } from "../types.ts";
import { assertAllowed } from "./acl.ts";

export type QueryFn = (
  sql: string,
  params: unknown[],
) => Promise<{ rows: Array<Record<string, unknown>> }>;

export type TranscriptOpts = {
  sinceDays: number;
  role?: string;
  maxSessions: number;
  includeExcerpts: boolean;
};

export type TranscriptSession = {
  path: string;
  batches: number;
  toolCalls: number;
  toolErrors: number;
  submissions: number;
  errors: number;
  excerpts: string[];
};

export type TranscriptSummary = {
  sessions: TranscriptSession[];
  error: string;
};

const AGG_SQL = `
  SELECT s.path,
         count(DISTINCT b.seq) AS batches,
         count(*) FILTER (WHERE r->>'type' = 'assistant_tool_call') AS tool_calls,
         count(*) FILTER (WHERE r->>'type' = 'tool_outcome' AND coalesce(r->>'output','') ILIKE '%error%') AS tool_errors
  FROM flue_conversation_streams s
  LEFT JOIN flue_conversation_stream_batches b ON b.path = s.path
    AND b.data NOT LIKE '%\\u0000%'
  LEFT JOIN LATERAL jsonb_array_elements(coalesce(b.data::jsonb, '[]'::jsonb)) r ON true
  WHERE s.path LIKE 'agents/%'
    AND ($1::text IS NULL OR s.path LIKE 'agents/' || $1 || '/%')
    AND s.path = ANY($3::text[])
    AND s.next_offset > 0
  GROUP BY s.path
  ORDER BY max(b.seq) DESC NULLS LAST
  LIMIT $2
`;

// `accepted_at` / `settled_at` are BIGINT epoch milliseconds in the Flue
// schema (see the Flue postgres adapter's ensureTables), so the window must be
// milliseconds too.
const SUBMISSIONS_SQL = `
  SELECT session_key, status, count(*) AS total,
         max(coalesce(settled_at, accepted_at)) AS last_at
  FROM flue_agent_submissions
  WHERE coalesce(settled_at, accepted_at) >= (extract(epoch from now()) * 1000)::bigint
                                            - $1::bigint * 86400000
  GROUP BY session_key, status
`;

/**
 * Excerpt rows for one stream path, with the origin of the turn they belong to.
 *
 * Origin rides on the **input entry** for a turn, not on its assistant rows: a
 * relay wake is delivered by `agent.dispatch()` and Flue namespaces that entry
 * `entry_dispatch_<submissionId>`, while a message typed into the runtime UI is
 * `entry_direct_<submissionId>` (both from `submissionEntryId(kind, id)`, and
 * every canonical record carries the `submissionId` it belongs to). So the
 * origin is a lookup on the turn's own input row, not a guess from prompt text.
 *
 * `LEFT JOIN` on purpose: a turn whose input predates this query (or whose rows
 * were pruned) keeps its excerpt and reports `NULL` origin, which the caller
 * renders as human/unknown. Absence must never hide an excerpt.
 *
 * Known gap, deliberate: a delivery that *joins* an in-flight turn diverges —
 * `buildSubmissionInputRecord` stamps the input record with the **joined
 * delivery's** `submissionId`, while the assistant rows carry the active host
 * submission's. That turn's assistant rows therefore find no input entry and
 * report `unknown`. `unknown` is tolerated by the contract (it means "not
 * provable from this stream"), and chasing the join chain would mean reading
 * Flue's `joining`/`joined` claims, which is more coupling than the digest is
 * worth. If the steward's digest shows `unknown` for turns that are visibly
 * machinery, this is why.
 */
const EXCERPTS_SQL = `
  SELECT b.path, r->>'type' AS type,
         coalesce(r->>'delta', r->>'content', r->>'output') AS body,
         origin.origin
  FROM flue_conversation_stream_batches b
  CROSS JOIN LATERAL jsonb_array_elements(b.data::jsonb) r
  LEFT JOIN LATERAL (
    SELECT CASE
             WHEN i->>'type' <> 'user_message' THEN NULL
             WHEN i->>'messageId' LIKE 'entry_dispatch_%' THEN 'wake'
             WHEN i->>'messageId' LIKE 'entry_direct_%' THEN 'human'
             ELSE NULL
           END AS origin
    FROM flue_conversation_stream_batches ib
    CROSS JOIN LATERAL jsonb_array_elements(ib.data::jsonb) i
    WHERE ib.path = b.path
      AND i->>'type' = 'user_message'
      AND i->>'submissionId' = r->>'submissionId'
      AND ib.data NOT LIKE '%\\u0000%'
    LIMIT 1
  ) origin ON true
  WHERE b.path = $1
    AND r->>'type' IN ('assistant_text_delta', 'tool_outcome')
    AND b.data NOT LIKE '%\\u0000%'
  ORDER BY b.seq DESC
  LIMIT 40
`;

/**
 * The origin of a turn, as `session_transcripts` reports it. `unknown` is the
 * honest answer for a turn whose input row is absent (old streams, pruned
 * rows): the digest must not claim a machine wake it cannot prove.
 */
export type TurnOrigin = "human" | "wake" | "unknown";

export function turnOriginFrom(value: unknown): TurnOrigin {
  return value === "human" || value === "wake" ? value : "unknown";
}

/**
 * One excerpt line. `unknown` is rendered plainly (the pre-origin shape) so a
 * stream written before the marker existed reads exactly as it did before.
 */
export function formatExcerpt(
  type: string,
  body: string,
  origin: TurnOrigin,
): string {
  const suffix = origin === "unknown" ? "" : ` [origin: ${origin}]`;
  return `${type}: ${body}${suffix}`;
}

/**
 * Did the wake's conversation produce a visible entry after the dispatch?
 *
 * The relay needs one boolean from the same join this module owns — "the
 * runtime was handed this wake and the conversation produced nothing visible" —
 * so the SQL lives here and is shared rather than copied. Scope is the
 * conversation's stream path (`agents/<role>/<conversationId>`, the path Flue's
 * `agentStreamPath` writes) and the window starts at the wake's dispatch time.
 *
 * Activity is the two entry types the steward's digest already treats as a
 * turn's work (`assistant_text_delta`, `tool_outcome`). Counting text alone is
 * what made the verdict wrong two times in three: a session whose first two
 * minutes are tool calls writes no text, and a text-only window called that
 * silence while the agent was working. A tool call writes its outcome when it
 * returns, so nothing is visible mid-call — which is why the relay also reads
 * the session status at the deadline rather than trusting this count alone.
 *
 * There is no timestamp column on `flue_conversation_stream_batches`: every
 * canonical record carries its own ISO-8601 `timestamp` inside the `data`
 * array, which is what this reads. The cast is guarded per row, so one
 * malformed record cannot raise for the whole conversation (which the caller
 * would read as a detector failure and stand down on).
 *
 * Returns the number of matching entries: 0 means the conversation stayed
 * silent for the window, so the caller moves on to the session read. A stream
 * the runtime never created has no rows, which is the same answer.
 */
const STREAM_ENTRY_SQL = `
  SELECT count(*) AS entries
  FROM flue_conversation_stream_batches b
  CROSS JOIN LATERAL jsonb_array_elements(b.data::jsonb) r
  WHERE b.path = $1
    AND r->>'type' IN ('assistant_text_delta', 'tool_outcome')
    AND b.data NOT LIKE '%\\u0000%'
    AND r->>'timestamp' ~ '^\\d{4}-\\d{2}-\\d{2}T'
    AND (r->>'timestamp')::timestamptz >= $2::timestamptz
`;

/** The stream path a Flue conversation id writes to (`agents/<role>/<id>`). */
export function streamPathForConversation(
  agentName: string,
  conversationId: string,
): string {
  return `agents/${agentName}/${conversationId}`;
}

/**
 * Count visible entries for one conversation at or after `sinceIso`.
 *
 * Best-effort: a query failure returns `null` so the caller can tell "no
 * database" from "the conversation is silent" and never posts a note on a
 * detector error.
 */
export async function streamEntriesSince(
  query: QueryFn,
  path: string,
  sinceIso: string,
): Promise<number | null> {
  try {
    const result = await query(STREAM_ENTRY_SQL, [path, sinceIso]);
    const row = result.rows[0];
    return row ? Number(row.entries ?? 0) : 0;
  } catch {
    return null;
  }
}

function streamPathFromSessionKey(key: string): string {
  try {
    const parts = JSON.parse(key.replace(/^agent-session:/, "")) as unknown[];
    const agentName = String(parts[0] ?? "");
    const instanceId = String(parts[1] ?? "");
    return `agents/${agentName}/${instanceId}`;
  } catch {
    return "";
  }
}

export async function collectTranscriptSummary(
  query: QueryFn,
  opts: TranscriptOpts,
): Promise<TranscriptSummary> {
  // The submissions ledger defines the time window: only sessions with a
  // submission inside `sinceDays` are in scope, and their stream paths seed the
  // aggregate filter.
  const subs = await query(SUBMISSIONS_SQL, [String(opts.sinceDays)]);
  const lastAt = new Map<string, number>();
  for (const row of subs.rows) {
    const path = streamPathFromSessionKey(String(row.session_key));
    if (!path) continue;
    const at = row.last_at == null ? 0 : Number(row.last_at);
    const previous = lastAt.get(path);
    if (previous === undefined || at > previous) lastAt.set(path, at);
  }
  const scoped = opts.role
    ? [...lastAt.entries()].filter(([path]) =>
      path.startsWith(`agents/${opts.role}/`)
    )
    : [...lastAt.entries()];
  const paths = scoped
    .sort((a, b) => b[1] - a[1])
    .slice(0, opts.maxSessions)
    .map(([path]) => path);
  const agg = await query(AGG_SQL, [
    opts.role ?? null,
    opts.maxSessions,
    paths,
  ]);
  const byPath = new Map<string, TranscriptSession>();
  for (const row of agg.rows) {
    const path = String(row.path);
    byPath.set(path, {
      path,
      batches: Number(row.batches ?? 0),
      toolCalls: Number(row.tool_calls ?? 0),
      toolErrors: Number(row.tool_errors ?? 0),
      submissions: 0,
      errors: 0,
      excerpts: [],
    });
  }
  for (const row of subs.rows) {
    const path = streamPathFromSessionKey(String(row.session_key));
    const entry = byPath.get(path);
    if (!entry) continue;
    entry.submissions += Number(row.total ?? 0);
    if (row.status === "error" || row.status === "failed") {
      entry.errors += Number(row.total ?? 0);
    }
  }
  const sessions = [...byPath.values()].sort(
    (a, b) => (lastAt.get(b.path) ?? 0) - (lastAt.get(a.path) ?? 0),
  );
  if (opts.includeExcerpts) {
    for (const entry of sessions) {
      const ex = await query(EXCERPTS_SQL, [entry.path]);
      entry.excerpts = ex.rows.map((r) =>
        formatExcerpt(
          String(r.type),
          String(r.body ?? "").slice(0, 500),
          turnOriginFrom(r.origin),
        )
      );
    }
  }
  return { sessions, error: "" };
}


export type TranscriptsOutput = TranscriptSummary;

export async function sessionTranscripts(
  _ctx: ToolContext,
  data: {
    sinceDays?: number;
    role?: string;
    includeExcerpts?: boolean;
    maxSessions?: number;
  },
): Promise<TranscriptsOutput> {
  assertAllowed(_ctx, "session.transcripts");
  const dsn = process.env.STEWARD_FLUE_DATABASE_URL ||
    process.env.FLUE_DATABASE_URL || process.env.DATABASE_URL;
  if (!dsn) {
    return { sessions: [], error: "no database DSN configured" };
  }
  const pool = new Pool({ connectionString: dsn, max: 2 });
  try {
    return await collectTranscriptSummary(
      (sql, params) => pool.query(sql, params as never[]),
      {
        sinceDays: Math.min(Math.max(data.sinceDays ?? 7, 1), 30),
        ...(data.role !== undefined ? { role: data.role } : {}),
        maxSessions: Math.min(Math.max(data.maxSessions ?? 25, 1), 100),
        includeExcerpts: data.includeExcerpts ?? false,
      },
    );
  } finally {
    await pool.end();
  }
}
