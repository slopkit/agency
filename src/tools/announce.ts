/**
 * Flue wrapper for the start note. The body lives in `core/announce.ts`.
 *
 * The per-turn latch arrives as an argument rather than through the tool
 * context: it is session state from a Flue hook, and only the Flue mount has
 * one. `create-tools.ts` mounts the tool only when a latch is supplied, so no
 * role can post a start note that preflight cannot recognise.
 */
import { defineTool } from "@flue/runtime";
import * as v from "valibot";
import { announce, type StartNoteLatch } from "./core/announce.ts";
import { ANNOUNCE_DESCRIPTION } from "./metadata.ts";
import type { ToolContext } from "./types.ts";

export function createAnnounceTool(ctx: ToolContext, latch: StartNoteLatch) {
  return defineTool({
    name: "mr_announce",
    description: ANNOUNCE_DESCRIPTION,
    input: v.object({ body: v.string() }),
    durable: true,
    async run({ data, step }) {
      return { output: await announce(ctx, { body: data.body }, latch, step) };
    },
  });
}
