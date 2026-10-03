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
