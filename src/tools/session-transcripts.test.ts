import { afterEach, describe, expect, it } from "vitest";
import { createSessionTranscriptsTool } from "./session-transcripts.ts";
import {
  collectTranscriptSummary,
  streamEntriesSince,
  streamPathForConversation,
} from "./core/session-transcripts.ts";

const runOpts = {
  signal: new AbortController().signal,
  log: { info() {}, warn() {}, error() {} },
  toolCallId: "t1",
};

describe("streamEntriesSince / streamPathForConversation", () => {
  it("builds the stream path Flue writes for a conversation", () => {
    expect(streamPathForConversation("developer", "kit-mr-1001-developer")).toBe(
      "agents/developer/kit-mr-1001-developer",
    );
  });

  it("counts the entries the join returns", async () => {
    const seen: Array<{ sql: string; params: unknown[] }> = [];
    const query = async (sql: string, params: unknown[]) => {
      seen.push({ sql, params });
      return { rows: [{ entries: "3" }] };
    };
    const count = await streamEntriesSince(
      query as never,
      "agents/developer/kit-mr-1001-developer",
      "2026-10-15T07:00:00.000Z",
    );
    expect(count).toBe(3);
    expect(seen[0]?.params).toEqual([
      "agents/developer/kit-mr-1001-developer",
      "2026-10-15T07:00:00.000Z",
    ]);
    // Reads the record's own ISO timestamp: the batches table has no time column.
    expect(seen[0]?.sql).toContain("assistant_text_delta");
    expect(seen[0]?.sql).toContain("r->>'timestamp'");
    // Guarded per row: one malformed record must not raise for the whole read.
    expect(seen[0]?.sql).toContain("~ '^\\d{4}-\\d{2}-\\d{2}T'");
  });

  it("counts a tool outcome as activity, not only assistant text", async () => {
    let sql = "";
    const query = async (text: string) => {
      sql = text;
      return { rows: [{ entries: 1 }] };
    };
    expect(
      await streamEntriesSince(query as never, "agents/tester/p", "2026-01-01T00:00:00Z"),
    ).toBe(1);
    // A session whose first two minutes are tool calls writes no text; the
    // verdict that only counted text called that silence while it was working.
    expect(sql).toContain("'tool_outcome'");
  });

  it("reads a zero count as silence, not an error", async () => {
    const query = async () => ({ rows: [{ entries: 0 }] });
    expect(
      await streamEntriesSince(query as never, "agents/tester/p", "2026-01-01T00:00:00Z"),
    ).toBe(0);
  });

  it("returns null (not silence) when the read fails", async () => {
    const query = async () => {
      throw new Error("no such table");
    };
    expect(
      await streamEntriesSince(query as never, "agents/tester/p", "2026-01-01T00:00:00Z"),
    ).toBeNull();
  });
});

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
            last_at: Date.parse("2026-10-02T00:00:00.000Z"),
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

  it("applies the role filter before limiting sessions", async () => {
    // Three planner sessions are newer than two developer sessions. With
    // maxSessions=2 a naive pre-slice would keep only planners and the role
    // filter would then return nothing.
    const sessions = [
      { role: "planner", instance: "kit-mr-1-planner", at: Date.parse("2026-10-02T05:00:00.000Z") },
      { role: "planner", instance: "kit-mr-2-planner", at: Date.parse("2026-10-02T04:00:00.000Z") },
      { role: "planner", instance: "kit-mr-3-planner", at: Date.parse("2026-10-02T03:00:00.000Z") },
      { role: "developer", instance: "kit-mr-4-developer", at: Date.parse("2026-10-02T02:00:00.000Z") },
      { role: "developer", instance: "kit-mr-5-developer", at: Date.parse("2026-10-02T01:00:00.000Z") },
    ];
    const pathOf = (s: (typeof sessions)[number]) =>
      `agents/${s.role}/${s.instance}`;
    const subsRows = sessions.map((s) => ({
      session_key: `agent-session:["${s.role}","${s.instance}"]`,
      status: "success",
      total: 1,
      last_at: s.at,
    }));
    const streamRows = sessions.map((s) => ({
      path: pathOf(s),
      batches: 1,
      tool_calls: 0,
      tool_errors: 0,
    }));
    let aggPaths: string[] = [];
    const query = async (sql: string, params: unknown[]) => {
      if (sql.includes("flue_agent_submissions")) return { rows: subsRows };
      if (sql.includes("flue_conversation_streams")) {
        aggPaths = params[2] as string[];
        const role = params[0] as string | null;
        const paths = params[2] as string[];
        return {
          rows: streamRows.filter((r) =>
            paths.includes(r.path) &&
            (!role || r.path.startsWith(`agents/${role}/`))
          ).slice(0, Number(params[1])),
        };
      }
      return { rows: [] };
    };
    const out = await collectTranscriptSummary(query as never, {
      sinceDays: 7,
      role: "developer",
      maxSessions: 2,
      includeExcerpts: false,
    });
    expect(aggPaths).toEqual([
      "agents/developer/kit-mr-4-developer",
      "agents/developer/kit-mr-5-developer",
    ]);
    expect(out.sessions.map((s) => s.path)).toEqual([
      "agents/developer/kit-mr-4-developer",
      "agents/developer/kit-mr-5-developer",
    ]);
  });

  it("treats a null last_at as epoch zero instead of NaN", async () => {
    // Real rows carry epoch milliseconds; a settled submission may leave the
    // value null. NaN would break both ordering and the maxSessions slice.
    const subsRows = [
      {
        session_key: 'agent-session:["planner","kit-mr-1-planner"]',
        status: "success",
        total: 1,
        last_at: null,
      },
      {
        session_key: 'agent-session:["developer","kit-mr-2-developer"]',
        status: "success",
        total: 1,
        last_at: Date.parse("2026-10-02T05:00:00.000Z"),
      },
    ];
    let aggPaths: string[] = [];
    const query = async (sql: string, params: unknown[]) => {
      if (sql.includes("flue_agent_submissions")) return { rows: subsRows };
      if (sql.includes("flue_conversation_streams")) {
        aggPaths = params[2] as string[];
        return {
          rows: aggPaths.map((path) => ({
            path,
            batches: 1,
            tool_calls: 0,
            tool_errors: 0,
          })),
        };
      }
      return { rows: [] };
    };
    const out = await collectTranscriptSummary(query as never, {
      sinceDays: 7,
      maxSessions: 10,
      includeExcerpts: false,
    });
    expect(aggPaths).toEqual([
      "agents/developer/kit-mr-2-developer",
      "agents/planner/kit-mr-1-planner",
    ]);
    expect(out.sessions.map((s) => s.path)).toEqual(aggPaths);
  });

  it("compares the submissions window in epoch milliseconds", async () => {
    let subsSql = "";
    const query = async (sql: string) => {
      if (sql.includes("flue_agent_submissions")) subsSql = sql;
      return { rows: [] };
    };
    await collectTranscriptSummary(query as never, {
      sinceDays: 7,
      maxSessions: 10,
      includeExcerpts: false,
    });
    expect(subsSql).toContain("(extract(epoch from now()) * 1000)::bigint");
    expect(subsSql).toContain("$1::bigint * 86400000");
    expect(subsSql).not.toContain("now() - (");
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

  it("emits text-typed coalesce arms in the excerpts query", async () => {
    const calls: string[] = [];
    const query = async (sql: string) => {
      calls.push(sql);
      if (sql.includes("flue_agent_submissions")) {
        return {
          rows: [{
            session_key: 'agent-session:["developer","kit-mr-9-developer"]',
            status: "success",
            total: 1,
            last_at: Date.parse("2026-10-02T00:00:00.000Z"),
          }],
        };
      }
      if (sql.includes("flue_conversation_streams")) {
        return {
          rows: [{
            path: "agents/developer/kit-mr-9-developer",
            batches: 1,
            tool_calls: 0,
            tool_errors: 0,
          }],
        };
      }
      return { rows: [] };
    };
    await collectTranscriptSummary(query as never, {
      sinceDays: 7,
      maxSessions: 10,
      includeExcerpts: true,
    });
    const excerptsSql =
      calls.find((sql) => sql.includes("AS body")) ?? "";
    expect(excerptsSql).toContain(
      "coalesce(r->>'delta', r->>'content', r->>'output') AS body",
    );
    expect(excerptsSql).toContain("r->>'output'");
    // A jsonb arm would raise `COALESCE types text and jsonb cannot be matched`.
    expect(excerptsSql).not.toContain("'output'::text");
    for (const arm of excerptsSql.matchAll(/coalesce\(([^)]*)\)/g)) {
      expect(arm[1]).not.toContain("'::text'");
    }
  });

  it("threads excerpt rows onto the session as `type: body`", async () => {
    // First coverage of the includeExcerpts branch: the excerpt query's rows
    // must land on sessions[*].excerpts, not just be emitted.
    const query = async (sql: string, params: unknown[]) => {
      if (sql.includes("flue_agent_submissions")) {
        return {
          rows: [{
            session_key: 'agent-session:["developer","kit-mr-9-developer"]',
            status: "success",
            total: 1,
            last_at: Date.parse("2026-10-02T00:00:00.000Z"),
          }],
        };
      }
      if (sql.includes("flue_conversation_streams")) {
        return {
          rows: [{
            path: "agents/developer/kit-mr-9-developer",
            batches: 1,
            tool_calls: 0,
            tool_errors: 0,
          }],
        };
      }
      expect(params).toEqual(["agents/developer/kit-mr-9-developer"]);
      return {
        rows: [
          { path: "agents/developer/kit-mr-9-developer", type: "tool_outcome", body: "boom error" },
          { path: "agents/developer/kit-mr-9-developer", type: "assistant_text_delta", body: "hi" },
        ],
      };
    };
    const out = await collectTranscriptSummary(query as never, {
      sinceDays: 7,
      maxSessions: 10,
      includeExcerpts: true,
    });
    expect(out.sessions[0].excerpts).toEqual([
      "tool_outcome: boom error",
      "assistant_text_delta: hi",
    ]);
  });

  it("reports the origin of a turn so a wake does not read as a person", async () => {
    const query = async (sql: string) => {
      if (sql.includes("flue_agent_submissions")) {
        return {
          rows: [{
            session_key: 'agent-session:["developer","kit-mr-9-developer"]',
            status: "success",
            total: 1,
            last_at: Date.parse("2026-10-02T00:00:00.000Z"),
          }],
        };
      }
      if (sql.includes("flue_conversation_streams")) {
        return {
          rows: [{
            path: "agents/developer/kit-mr-9-developer",
            batches: 2,
            tool_calls: 0,
            tool_errors: 0,
          }],
        };
      }
      return {
        rows: [
          {
            path: "agents/developer/kit-mr-9-developer",
            type: "assistant_text_delta",
            body: "on it",
            origin: "human",
          },
          {
            path: "agents/developer/kit-mr-9-developer",
            type: "assistant_text_delta",
            body: "wiping sessions",
            origin: "wake",
          },
        ],
      };
    };
    const out = await collectTranscriptSummary(query as never, {
      sinceDays: 7,
      maxSessions: 10,
      includeExcerpts: true,
    });
    expect(out.sessions[0].excerpts).toEqual([
      "assistant_text_delta: on it [origin: human]",
      "assistant_text_delta: wiping sessions [origin: wake]",
    ]);
  });

  it("reports unknown (not an error) for a stream with no origin marker", async () => {
    const query = async (sql: string) => {
      if (sql.includes("flue_agent_submissions")) {
        return {
          rows: [{
            session_key: 'agent-session:["developer","kit-mr-9-developer"]',
            status: "success",
            total: 1,
            last_at: Date.parse("2026-10-02T00:00:00.000Z"),
          }],
        };
      }
      if (sql.includes("flue_conversation_streams")) {
        return {
          rows: [{
            path: "agents/developer/kit-mr-9-developer",
            batches: 1,
            tool_calls: 0,
            tool_errors: 0,
          }],
        };
      }
      // Old batch: the LEFT JOIN finds no input entry, so `origin` is absent.
      return {
        rows: [{
          path: "agents/developer/kit-mr-9-developer",
          type: "tool_outcome",
          body: "exit 1",
        }],
      };
    };
    const out = await collectTranscriptSummary(query as never, {
      sinceDays: 7,
      maxSessions: 10,
      includeExcerpts: true,
    });
    // No marker appended: the pre-origin excerpt shape is preserved exactly.
    expect(out.sessions[0].excerpts).toEqual(["tool_outcome: exit 1"]);
  });

  it("joins origin on the turn's input entry, not on prompt text", async () => {
    const calls: string[] = [];
    const query = async (sql: string) => {
      calls.push(sql);
      if (sql.includes("flue_agent_submissions")) {
        return {
          rows: [{
            session_key: 'agent-session:["developer","kit-mr-9-developer"]',
            status: "success",
            total: 1,
            last_at: Date.parse("2026-10-02T00:00:00.000Z"),
          }],
        };
      }
      if (sql.includes("flue_conversation_streams")) {
        return {
          rows: [{
            path: "agents/developer/kit-mr-9-developer",
            batches: 1,
            tool_calls: 0,
            tool_errors: 0,
          }],
        };
      }
      return { rows: [] };
    };
    await collectTranscriptSummary(query as never, {
      sinceDays: 7,
      maxSessions: 10,
      includeExcerpts: true,
    });
    const excerptsSql = calls.find((sql) => sql.includes("AS body")) ?? "";
    // The two Flue delivery kinds: `dispatch` is the relay, `direct` is the UI.
    expect(excerptsSql).toContain("entry_dispatch_%");
    expect(excerptsSql).toContain("entry_direct_%");
    // Absence of an input row must not drop the excerpt.
    expect(excerptsSql).toContain("LEFT JOIN LATERAL");
  });

  it("returns output-based excerpt bodies now that the arm is text", async () => {
    // The old `r->'output'::text` arm raised at query time, so no excerpt row
    // ever came back. A tool_outcome with only `output` must now render.
    const query = async (sql: string) => {
      if (sql.includes("flue_agent_submissions")) {
        return {
          rows: [{
            session_key: 'agent-session:["developer","kit-mr-9-developer"]',
            status: "success",
            total: 1,
            last_at: Date.parse("2026-10-02T00:00:00.000Z"),
          }],
        };
      }
      if (sql.includes("flue_conversation_streams")) {
        return {
          rows: [{
            path: "agents/developer/kit-mr-9-developer",
            batches: 1,
            tool_calls: 0,
            tool_errors: 0,
          }],
        };
      }
      return {
        rows: [{
          path: "agents/developer/kit-mr-9-developer",
          type: "tool_outcome",
          body: "exit 1",
        }],
      };
    };
    const out = await collectTranscriptSummary(query as never, {
      sinceDays: 7,
      maxSessions: 10,
      includeExcerpts: true,
    });
    expect(out.sessions[0].excerpts).toContain("tool_outcome: exit 1");
  });

  it("leaves a \\u0000-free window unchanged", async () => {
    // Happy path: no guard hits, so the aggregate reports the same rows it
    // would without the guard.
    const batches = [
      { seq: 1, data: '[{"type":"assistant_tool_call","name":"Read"}]' },
      { seq: 2, data: '[{"type":"tool_outcome","output":"boom error"}]' },
    ];
    const query = async (sql: string, params: unknown[]) => {
      if (sql.includes("flue_agent_submissions")) {
        return {
          rows: [{
            session_key: 'agent-session:["developer","kit-mr-9-developer"]',
            status: "success",
            total: 3,
            last_at: Date.parse("2026-10-02T00:00:00.000Z"),
          }],
        };
      }
      if (sql.includes("flue_conversation_streams")) {
        const paths = params[2] as string[];
        return {
          rows: paths.map((path) => {
            const records = batches.flatMap((b) =>
              JSON.parse(b.data) as Array<{ type: string; output?: string }>
            );
            return {
              path,
              batches: batches.length,
              tool_calls:
                records.filter((r) => r.type === "assistant_tool_call").length,
              tool_errors:
                records.filter((r) =>
                  r.type === "tool_outcome" &&
                  (r.output ?? "").includes("error")
                ).length,
            };
          }),
        };
      }
      return { rows: [] };
    };
    const out = await collectTranscriptSummary(query as never, {
      sinceDays: 7,
      maxSessions: 10,
      includeExcerpts: false,
    });
    expect(out.error).toBe("");
    expect(out.sessions[0]).toMatchObject({
      path: "agents/developer/kit-mr-9-developer",
      batches: 2,
      toolCalls: 1,
      toolErrors: 1,
      submissions: 3,
    });
  });

  it("drops \\u0000-bearing batches from both queries", async () => {
    const calls: string[] = [];
    const query = async (sql: string) => {
      calls.push(sql);
      if (sql.includes("flue_agent_submissions")) {
        return {
          rows: [{
            session_key: 'agent-session:["developer","kit-mr-9-developer"]',
            status: "success",
            total: 1,
            last_at: Date.parse("2026-10-02T00:00:00.000Z"),
          }],
        };
      }
      if (sql.includes("flue_conversation_streams")) {
        return {
          rows: [{
            path: "agents/developer/kit-mr-9-developer",
            batches: 2,
            tool_calls: 1,
            tool_errors: 0,
          }],
        };
      }
      return { rows: [] };
    };
    await collectTranscriptSummary(query as never, {
      sinceDays: 7,
      maxSessions: 10,
      includeExcerpts: true,
    });
    const aggSql =
      calls.find((sql) => sql.includes("flue_conversation_streams")) ?? "";
    const excerptsSql = calls.find((sql) => sql.includes("AS body")) ?? "";
    const guard = "b.data NOT LIKE '%\\u0000%'";
    expect(aggSql).toContain(guard);
    expect(excerptsSql).toContain(guard);
  });

  it("keeps the session's other batches when one carries \\u0000", async () => {
    // The guard drops the poisoned batch at the join; the remaining batches
    // still aggregate instead of the window erroring out.
    const batches = [
      { seq: 1, data: '[{"type":"tool_outcome","output":"boom"}]' },
      { seq: 2, data: '[{"type":"tool_outcome","output":"\\u0000"}]' },
    ];
    const query = async (sql: string, params: unknown[]) => {
      if (sql.includes("flue_agent_submissions")) {
        return {
          rows: [{
            session_key: 'agent-session:["developer","kit-mr-9-developer"]',
            status: "success",
            total: 1,
            last_at: Date.parse("2026-10-02T00:00:00.000Z"),
          }],
        };
      }
      if (sql.includes("flue_conversation_streams")) {
        const paths = params[2] as string[];
        return {
          rows: paths.map((path) => {
            const clean = batches.filter((b) => !b.data.includes("\\u0000"));
            const records = clean.flatMap((b) =>
              JSON.parse(b.data) as Array<{ type: string; output: string }>
            );
            return {
              path,
              batches: clean.length,
              tool_calls:
                records.filter((r) => r.type === "assistant_tool_call").length,
              tool_errors:
                records.filter((r) =>
                  r.type === "tool_outcome" && r.output.includes("error")
                ).length,
            };
          }),
        };
      }
      return { rows: [] };
    };
    const out = await collectTranscriptSummary(query as never, {
      sinceDays: 7,
      maxSessions: 10,
      includeExcerpts: false,
    });
    expect(out.error).toBe("");
    expect(out.sessions[0]).toMatchObject({
      path: "agents/developer/kit-mr-9-developer",
      batches: 1,
      toolCalls: 0,
    });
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
    const tool = createSessionTranscriptsTool({ role: "steward" } as never);
    const result = await (tool as { run: (a: unknown) => Promise<unknown> })
      .run({ data: {}, ...runOpts }) as { output: { error: string } };
    expect(result.output.error).toContain("no database DSN");
  });
});
