/**
 * Flue wrapper for the session-transcripts tool. The body lives in
 * `src/tools/core/session-transcripts.ts` (Flue-free, shared with the OpenCode
 * adapters).
 */
import { defineTool } from "@flue/runtime";
import * as v from "valibot";
import { sessionTranscripts } from "./core/session-transcripts.ts";
import type { ToolContext } from "./types.ts";
import { SESSION_TRANSCRIPTS_DESCRIPTION } from "./metadata.ts";

export function createSessionTranscriptsTool(ctx: ToolContext) {
  return defineTool({
    name: "session_transcripts",
    description: SESSION_TRANSCRIPTS_DESCRIPTION,
    input: v.object({
      sinceDays: v.optional(v.number()),
      role: v.optional(v.string()),
      includeExcerpts: v.optional(v.boolean()),
      maxSessions: v.optional(v.number()),
    }),
    async run({ data }) {
      return {
        output: await sessionTranscripts(ctx, {
          ...(data.sinceDays !== undefined
            ? { sinceDays: data.sinceDays }
            : {}),
          ...(data.role !== undefined ? { role: data.role } : {}),
          ...(data.includeExcerpts !== undefined
            ? { includeExcerpts: data.includeExcerpts }
            : {}),
          ...(data.maxSessions !== undefined
            ? { maxSessions: data.maxSessions }
            : {}),
        }),
      };
    },
  });
}
