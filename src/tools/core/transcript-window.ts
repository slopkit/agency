/**
 * A deterministic, line-addressed window over one Flue session stream.
 *
 * The transcripts digest answers "how much work happened": counters, and the
 * last forty rows newest-first. A reader who needs to know *what was decided*
 * cannot walk that shape, and a human turn buried under two hundred tool calls
 * is invisible in it. This module returns a window instead: it starts at a
 * human turn, keeps the log that follows, compresses a tool call to its name and
 * a short input, and points at the next line so a reader can continue.
 *
 * Outputs are not copied into a store. A tool call's result already lives in the
 * Postgres stream, so the window carries a reference (`out:<batch>.<index>`) and
 * `transcriptOutput` re-reads that record on demand. A session on another
 * machine resolves the same reference, which a scratch file could never do.
 *
 * Human versus machine is a payload question, not only an entry-name question.
 * Flue marks a relay-delivered turn `entry_dispatch_<id>` and a turn typed into
 * the runtime UI `entry_direct_<id>`, but a person's MR comment arrives *inside*
 * a dispatched wake: its prompt carries the `Note:` line the relay built. A
 * scheduled run arrives through the same channel and carries no note. So
 * `entry_direct_` is human, and `entry_dispatch_` is human only when the
 * delivered text carries a note.
 */
import { Pool } from "pg";

import { errorMessage } from "../../errors.ts";
import type { ToolContext } from "../types.ts";
import { assertAllowed } from "./acl.ts";

/** One record inside a stream batch, addressed by `(seq, index)`. */
export type StreamRecord = {
  seq: number;
  index: number;
  type: string;
  record: Record<string, unknown>;
};

/** A window's cursor: a batch sequence and an index inside its record array. */
export type StreamCursor = { seq: number; index: number };

export type WindowOptions = {
  /** Where to start looking for a human turn. Defaults to the head of the stream. */
  cursor?: string;
  /** Emitted lines before the window closes early. */
  maxLines?: number;
  /** Batches read per call. Bounds a stream that grew while the reader was away. */
  maxBatches?: number;
};

export type TranscriptWindow = {
  path: string;
  /** The human turn the window opened on, or null when none follows the cursor. */
  start: string | null;
  /** Where to continue; null at the end of the stream. */
  next: string | null;
  lines: string[];
  error: string;
};

export type QueryFn = (
  sql: string,
  params: unknown[],
) => Promise<{ rows: Array<Record<string, unknown>> }>;

const DEFAULT_MAX_LINES = 20;
const DEFAULT_MAX_BATCHES = 200;
const INPUT_LIMIT = 100;
const RECORD_BODY_LIMIT = 200;
/** A resolved tool output is a document, not a window; bound what one call returns. */
const OUTPUT_LIMIT = 12_000;

const STREAM_SQL = `
  SELECT b.seq, b.data
  FROM flue_conversation_stream_batches b
  WHERE b.path = $1
    AND b.seq >= $2
    AND b.data NOT LIKE '%\\u0000%'
  ORDER BY b.seq ASC
  LIMIT $3
`;

const RECORD_SQL = `
  SELECT b.seq, b.data
  FROM flue_conversation_stream_batches b
  WHERE b.path = $1 AND b.seq = $2
    AND b.data NOT LIKE '%\\u0000%'
  LIMIT 1
`;

/** `12.3` → `{seq: 12, index: 3}`. A malformed cursor starts at the head. */
export function parseCursor(cursor: string | undefined): StreamCursor {
  if (!cursor) return { seq: 0, index: 0 };
  const match = /^(\d+)(?:\.(\d+))?$/.exec(cursor.trim());
  if (!match) return { seq: 0, index: 0 };
  return { seq: Number(match[1]), index: Number(match[2] ?? 0) };
}

/** The stable id of a record inside its stream. */
export function recordRef(record: { seq: number; index: number }): string {
  return `${record.seq}.${record.index}`;
}

/** The reference a tool call hands to `transcriptOutput`. */
export function outputRef(record: { seq: number; index: number }): string {
  return `out:${recordRef(record)}`;
}

function asText(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value
      .map((part) => {
        if (typeof part === "string") return part;
        if (part && typeof part === "object") {
          const candidate = part as Record<string, unknown>;
          const text = candidate.text ?? candidate.content;
          if (typeof text === "string") return text;
        }
        return "";
      })
      .join("");
  }
  return "";
}

/** The message text of a user record, from whichever field the runtime used. */
function userText(record: Record<string, unknown>): string {
  const direct = asText(record.content);
  if (direct) return direct;
  const parts = asText(record.parts);
  if (parts) return parts;
  return asText(record.text ?? record.delta);
}

/**
 * Whether a user record is a person, and the text they sent.
 *
 * `entry_direct_` is a turn typed into the runtime UI. `entry_dispatch_` is a
 * relay delivery, which carries a person's MR comment for a note wake and a
 * machine briefing for a scheduled one; the `Note:` line is the relay's own
 * marker for the first case.
 */
export function classifyUserRecord(
  record: Record<string, unknown>,
): { kind: "human" | "wake"; text: string } {
  const messageId = typeof record.messageId === "string" ? record.messageId : "";
  const text = userText(record);
  if (messageId.startsWith("entry_direct_")) return { kind: "human", text };
  if (messageId.startsWith("entry_dispatch_")) {
    const humanComment = /(?:^|\n)Note:[ \t]*(\S[\s\S]*)$/.exec(text);
    if (humanComment) return { kind: "human", text: humanComment[1]!.trim() };
    return { kind: "wake", text };
  }
  // A record with no entry id predates the marker. Reporting it as a machine
  // wake would hide a person; reporting it as a person would invent one. The
  // window keeps it and labels it `user`, and the caller can judge.
  return { kind: "wake", text };
}

function flatten(
  seq: number,
  data: unknown,
): StreamRecord[] {
  if (!Array.isArray(data)) return [];
  const out: StreamRecord[] = [];
  data.forEach((record, index) => {
    if (!record || typeof record !== "object") return;
    const typed = record as Record<string, unknown>;
    if (typeof typed.type !== "string") return;
    out.push({ seq, index, type: typed.type, record: typed });
  });
  return out;
}

function oneLine(text: string, limit: number): string {
  const flattened = text.replace(/\s+/g, " ").trim();
  if (flattened.length <= limit) return flattened;
  return `${flattened.slice(0, Math.max(0, limit - 1)).trimEnd()}…`;
}

/** The argument text of a tool call, whichever field the runtime used. */
export function toolInputText(record: Record<string, unknown>): string {
  const raw = record.input ?? record.args ?? record.arguments ?? record.parameters;
  if (raw === undefined || raw === null) return "";
  if (typeof raw === "string") return raw;
  try {
    return JSON.stringify(raw);
  } catch {
    return String(raw);
  }
}

function byteSize(text: string): string {
  const bytes = Buffer.byteLength(text, "utf8");
  if (bytes < 1024) return `${bytes} B`;
  return `${(bytes / 1024).toFixed(1)} KB`;
}

export function toolOutputText(record: Record<string, unknown>): string {
  const raw = record.output ?? record.result ?? record.content ?? record.value;
  if (raw === undefined || raw === null) return "";
  if (typeof raw === "string") return raw;
  try {
    return JSON.stringify(raw, null, 2);
  } catch {
    return String(raw);
  }
}

/**
 * One human turn and the log that follows it.
 *
 * The window opens on the first human turn at or after the cursor, keeps up to
 * `maxLines` lines, and stops before the next human turn so the next window
 * starts cleanly on a person's words. A window that stops on the line limit
 * reports the very next record as `next`, so nothing between windows is lost.
 */
export function buildWindow(
  records: readonly StreamRecord[],
  opts: { path: string; cursor?: StreamCursor; maxLines?: number; more?: boolean },
): TranscriptWindow {
  const maxLines = Math.max(1, opts.maxLines ?? DEFAULT_MAX_LINES);
  const cursor = opts.cursor ?? { seq: 0, index: 0 };
  const after = (record: StreamRecord): boolean =>
    record.seq > cursor.seq ||
    (record.seq === cursor.seq && record.index >= cursor.index);

  const startIndex = records.findIndex((record) =>
    record.type === "user_message" &&
    classifyUserRecord(record.record).kind === "human" &&
    after(record)
  );
  if (startIndex < 0) {
    return {
      path: opts.path,
      start: null,
      next: null,
      lines: [],
      error: "",
    };
  }

  const lines: string[] = [];
  let next: string | null = null;
  let textBuffer: { ref: string; body: string } | null = null;
  const flushText = (): void => {
    if (!textBuffer) return;
    const body = oneLine(textBuffer.body, RECORD_BODY_LIMIT);
    if (body) lines.push(`L${textBuffer.ref} [text] ${body}`);
    textBuffer = null;
  };

  for (let i = startIndex; i < records.length; i += 1) {
    const record = records[i]!;
    const ref = recordRef(record);
    if (i > startIndex && record.type === "user_message") {
      const kind = classifyUserRecord(record.record).kind;
      if (kind === "human") {
        flushText();
        next = ref;
        break;
      }
    }
    if (lines.length >= maxLines) {
      flushText();
      if (lines.length >= maxLines) {
        next = ref;
        break;
      }
    }
    switch (record.type) {
      case "assistant_text_delta":
      case "assistant_text": {
        const delta = asText(
          record.record.delta ?? record.record.text ?? record.record.content,
        );
        if (!textBuffer) textBuffer = { ref, body: "" };
        textBuffer.body += delta;
        continue;
      }
      case "assistant_tool_call": {
        flushText();
        const name = typeof record.record.name === "string"
          ? record.record.name
          : "tool";
        const input = oneLine(toolInputText(record.record), INPUT_LIMIT);
        lines.push(`L${ref} [tool] ${name} ${input}${input ? " " : ""}→ ${outputRef(record)}`);
        continue;
      }
      case "tool_outcome": {
        const output = toolOutputText(record.record);
        const label = output ? `(${byteSize(output)})` : "(empty)";
        lines.push(`L${ref} [result] ${label} → ${outputRef(record)}`);
        continue;
      }
      case "user_message": {
        const classified = classifyUserRecord(record.record);
        flushText();
        if (classified.kind === "human") {
          lines.push(`L${ref} [human] ${oneLine(classified.text, RECORD_BODY_LIMIT)}`);
        } else {
          lines.push(`L${ref} [wake] ${oneLine(classified.text, RECORD_BODY_LIMIT)}`);
        }
        continue;
      }
      default: {
        const body = oneLine(
          asText(
            record.record.text ?? record.record.delta ?? record.record.content ??
              record.record.output,
          ),
          RECORD_BODY_LIMIT,
        );
        if (!body) continue;
        flushText();
        lines.push(`L${ref} [${record.type}] ${body}`);
      }
    }
  }
  flushText();

  if (!next) {
    // The walk ran out of loaded records. If more batches exist behind the
    // read limit, continue after the last record; otherwise the stream ended.
    const last = records[records.length - 1];
    next = opts.more && last
      ? recordRef({ seq: last.seq, index: last.index + 1 })
      : null;
  }

  return { path: opts.path, start: recordRef(records[startIndex]!), next, lines, error: "" };
}

/** Read the batches a window needs, from the cursor's batch onward. */
export async function loadStream(
  query: QueryFn,
  path: string,
  opts: { fromSeq?: number; maxBatches?: number } = {},
): Promise<{ records: StreamRecord[]; more: boolean }> {
  const limit = opts.maxBatches ?? DEFAULT_MAX_BATCHES;
  const result = await query(STREAM_SQL, [path, opts.fromSeq ?? 0, limit]);
  const records: StreamRecord[] = [];
  for (const row of result.rows) {
    const seq = Number(row.seq);
    let parsed: unknown;
    try {
      parsed = typeof row.data === "string" ? JSON.parse(row.data) : row.data;
    } catch {
      continue;
    }
    records.push(...flatten(seq, parsed));
  }
  return { records, more: result.rows.length >= limit };
}

/** Validate the stream path a caller names. */
export function normaliseStreamPath(path: string): string | { error: string } {
  const trimmed = path.trim().replace(/^\/+/, "");
  if (!trimmed) return { error: "A stream path is required (agents/<role>/<conversation>)." };
  if (!/^agents\/[a-z0-9-]+\/[^/]+$/i.test(trimmed)) {
    return {
      error:
        `Not a stream path: "${path}". Expected agents/<role>/<conversationId>; ` +
        "session_transcripts lists the paths.",
    };
  }
  return trimmed;
}

export async function transcriptWindow(
  query: QueryFn,
  data: { path: string; cursor?: string; maxLines?: number },
): Promise<TranscriptWindow> {
  const path = normaliseStreamPath(data.path);
  if (typeof path !== "string") {
    return { path: data.path, start: null, next: null, lines: [], error: path.error };
  }
  const cursor = parseCursor(data.cursor);
  const { records, more } = await loadStream(query, path, { fromSeq: cursor.seq });
  const window = buildWindow(records, {
    path,
    cursor,
    ...(data.maxLines !== undefined ? { maxLines: data.maxLines } : {}),
    more,
  });
  return window;
}

export async function transcriptOutput(
  query: QueryFn,
  data: { path: string; ref: string },
): Promise<{ ref: string; text: string; error: string }> {
  const path = normaliseStreamPath(data.path);
  if (typeof path !== "string") {
    return { ref: data.ref, text: "", error: path.error };
  }
  const match = /^(?:out:)?(\d+)\.(\d+)$/.exec(data.ref.trim());
  if (!match) {
    return {
      ref: data.ref,
      text: "",
      error: `Not an output reference: "${data.ref}". Use the ref printed on a [tool] or [result] line, e.g. out:412.3.`,
    };
  }
  const seq = Number(match[1]);
  const index = Number(match[2]);
  const result = await query(RECORD_SQL, [path, seq]);
  const row = result.rows[0];
  if (!row) {
    return { ref: data.ref, text: "", error: `No batch ${seq} in ${path}.` };
  }
  let parsed: unknown;
  try {
    parsed = typeof row.data === "string" ? JSON.parse(row.data) : row.data;
  } catch {
    return { ref: data.ref, text: "", error: `Batch ${seq} is not readable JSON.` };
  }
  const records = flatten(seq, parsed);
  const record = records.find((candidate) => candidate.index === index);
  if (!record) {
    return { ref: data.ref, text: "", error: `Batch ${seq} has no record ${index}.` };
  }
  const body = toolOutputText(record.record) ||
    asText(record.record.text ?? record.record.delta);
  if (!body) {
    return { ref: data.ref, text: "", error: `Record ${data.ref} carries no output text.` };
  }
  const text = body.length > OUTPUT_LIMIT
    ? `${body.slice(0, OUTPUT_LIMIT)}\n… (${byteSize(body)} total; truncated at ${OUTPUT_LIMIT} characters)`
    : body;
  return { ref: data.ref, text, error: "" };
}

/** A pool-per-call reader, matching the transcripts digest. */
export function transcriptQueryFromEnv(): QueryFn | { error: string } {
  const dsn = process.env.STEWARD_FLUE_DATABASE_URL ||
    process.env.KIT_FLUE_DATABASE_URL ||
    process.env.FLUE_DATABASE_URL || process.env.DATABASE_URL;
  if (!dsn) return { error: "no database DSN configured" };
  return async (sql, params) => {
    const pool = new Pool({ connectionString: dsn, max: 2 });
    try {
      return await pool.query(sql, params as never[]);
    } finally {
      await pool.end();
    }
  };
}

/** The tool bodies: ACL gate, DSN resolution, and the pure functions above. */
export type TranscriptWindowToolOutput = TranscriptWindow;
export type TranscriptOutputToolOutput = {
  ref: string;
  text: string;
  error: string;
};

export async function transcriptWindowTool(
  ctx: ToolContext,
  data: { path: string; cursor?: string; maxLines?: number },
): Promise<TranscriptWindowToolOutput> {
  assertAllowed(ctx, "session.transcriptWindow");
  const query = transcriptQueryFromEnv();
  if (typeof query !== "function") {
    return { path: data.path, start: null, next: null, lines: [], error: query.error };
  }
  try {
    return await transcriptWindow(query, data);
  } catch (err) {
    return {
      path: data.path,
      start: null,
      next: null,
      lines: [],
      error: errorMessage(err),
    };
  }
}

export async function transcriptOutputTool(
  ctx: ToolContext,
  data: { path: string; ref: string },
): Promise<TranscriptOutputToolOutput> {
  assertAllowed(ctx, "session.transcriptOutput");
  const query = transcriptQueryFromEnv();
  if (typeof query !== "function") {
    return { ref: data.ref, text: "", error: query.error };
  }
  try {
    return await transcriptOutput(query, data);
  } catch (err) {
    return { ref: data.ref, text: "", error: errorMessage(err) };
  }
}
