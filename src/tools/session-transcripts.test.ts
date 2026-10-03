import { afterEach, describe, expect, it } from "vitest";
import {
  collectTranscriptSummary,
  createSessionTranscriptsTool,
} from "./session-transcripts.ts";

const runOpts = {
  signal: new AbortController().signal,
  log: { info() {}, warn() {}, error() {} },
  toolCallId: "t1",
};

describe("collectTranscriptSummary", () => {
  it("aggregates sessions and flattens errors", async () => {
    const calls: string[] = [];
    const query = async (sql: string) => {
      calls.push(sql);
      if (sql.includes("flue_agent_submissions")) {
        return {
          rows: [{
            session_key: 'agent-session:["developer","kit-mr-9-developer"]',
            status: "error",
            total: 2,
          }],
        };
      }
      return {
        rows: [{
          path: "agents/developer/kit-mr-9-developer",
          batches: 4,
          tool_calls: 7,
          tool_errors: 1,
        }],
      };
    };
    const out = await collectTranscriptSummary(query as never, {
      sinceDays: 7,
      maxSessions: 10,
      includeExcerpts: false,
    });
    expect(out.sessions[0]).toMatchObject({
      path: "agents/developer/kit-mr-9-developer",
      batches: 4,
      toolErrors: 1,
      submissions: 2,
      errors: 2,
    });
    expect(calls.length).toBeGreaterThan(0);
  });

  it("restricts the aggregate to sessions with a submission in the window", async () => {
    const all = [
      {
        path: "agents/developer/kit-mr-9-developer",
        batches: 4,
        tool_calls: 7,
        tool_errors: 1,
      },
      {
        path: "agents/planner/kit-mr-1-planner",
        batches: 2,
        tool_calls: 3,
        tool_errors: 0,
      },
    ];
    let aggPaths: unknown = null;
    const query = async (sql: string, params: unknown[]) => {
      if (sql.includes("flue_agent_submissions")) {
        return {
          rows: [{
            session_key: 'agent-session:["developer","kit-mr-9-developer"]',
            status: "success",
            total: 1,
            last_at: "2026-10-02T00:00:00.000Z",
          }],
        };
      }
      if (sql.includes("flue_conversation_streams")) {
        aggPaths = params[2];
        const paths = params[2] as string[];
        return { rows: all.filter((r) => paths.includes(r.path)) };
      }
      return { rows: [] };
    };
    const out = await collectTranscriptSummary(query as never, {
      sinceDays: 7,
      maxSessions: 10,
      includeExcerpts: false,
    });
    expect(aggPaths).toEqual(["agents/developer/kit-mr-9-developer"]);
    expect(out.sessions.map((s) => s.path)).toEqual([
      "agents/developer/kit-mr-9-developer",
    ]);
  });

  it("counts a fanned-out batch once via DISTINCT", async () => {
    // One batch row fans out to N rows through jsonb_array_elements, so the
    // aggregate must count distinct b.seq values, not array elements.
    const calls: string[] = [];
    const query = async (sql: string) => {
      calls.push(sql);
      if (sql.includes("flue_agent_submissions")) return { rows: [] };
      return {
        rows: [{
          path: "agents/developer/kit-mr-1-developer",
          batches: 1,
          tool_calls: 3,
          tool_errors: 0,
        }],
      };
    };
    const out = await collectTranscriptSummary(query as never, {
      sinceDays: 7,
      maxSessions: 10,
      includeExcerpts: false,
    });
    expect(out.sessions[0].batches).toBe(1);
    const aggSql = calls.find((sql) => sql.includes("flue_conversation_streams")) ??
      "";
    expect(aggSql).toContain("count(DISTINCT b.seq) AS batches");
    expect(aggSql).not.toContain("count(b.seq) AS batches");
  });
});

describe("createSessionTranscriptsTool", () => {
  const keys = [
    "STEWARD_FLUE_DATABASE_URL",
    "FLUE_DATABASE_URL",
    "DATABASE_URL",
  ] as const;
  const saved: Record<string, string | undefined> = {};
  for (const k of keys) saved[k] = process.env[k];
  afterEach(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it("errors without a DSN", async () => {
    for (const k of keys) delete process.env[k];
    const tool = createSessionTranscriptsTool({} as never);
    const result = await (tool as { run: (a: unknown) => Promise<unknown> })
      .run({ data: {}, ...runOpts }) as { output: { error: string } };
    expect(result.output.error).toContain("no database DSN");
  });
});
