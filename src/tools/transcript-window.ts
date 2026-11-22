/**
 * Flue wrappers for the transcript window. The bodies live in
 * `src/tools/core/transcript-window.ts` (Flue-free, shared with the OpenCode
 * adapters).
 */
import { defineTool } from "@flue/runtime";
import * as v from "valibot";
import {
  transcriptOutputTool,
  transcriptWindowTool,
} from "./core/transcript-window.ts";
import {
  TRANSCRIPT_OUTPUT_DESCRIPTION,
  TRANSCRIPT_WINDOW_DESCRIPTION,
} from "./metadata.ts";
import type { ToolContext } from "./types.ts";

export function createTranscriptWindowTool(ctx: ToolContext) {
  return defineTool({
    name: "session_transcript_window",
    description: TRANSCRIPT_WINDOW_DESCRIPTION,
    input: v.object({
      path: v.string(),
      cursor: v.optional(v.string()),
      maxLines: v.optional(v.number()),
    }),
    async run({ data }) {
      return {
        output: await transcriptWindowTool(ctx, {
          path: data.path,
          ...(data.cursor !== undefined ? { cursor: data.cursor } : {}),
          ...(data.maxLines !== undefined ? { maxLines: data.maxLines } : {}),
        }),
      };
    },
  });
}

export function createTranscriptOutputTool(ctx: ToolContext) {
  return defineTool({
    name: "session_transcript_output",
    description: TRANSCRIPT_OUTPUT_DESCRIPTION,
    input: v.object({
      path: v.string(),
      ref: v.string(),
    }),
    async run({ data }) {
      return {
        output: await transcriptOutputTool(ctx, {
          path: data.path,
          ref: data.ref,
        }),
      };
    },
  });
}
