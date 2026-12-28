"use agent";
import { useSkill, useTool } from "@flue/runtime";
import { identityForRole } from "@slopkit/agency/agents/identities";
import {
  agentInstructions,
  indexerInitialDataSchema,
  mountAgentBase,
  toolContextFromEnv,
  type IndexerInitialData,
} from "@slopkit/agency/runtime";
import { createToolsForRole } from "@slopkit/agency/tools";
import { indexerDailyBriefing } from "../runtime/daily-briefings.ts";
import indexer from "../skills/indexer/SKILL.md";
import { useLayerSkill } from "../skills/layer-skill.ts";
import { roleDurability, runCostLimitNote } from "./run-limits.ts";

/**
 * A mention is a correction to one page, not a daily run. Telling a session
 * "bring the page up to date" when a person asked about one line invites it to
 * rewrite the page around the answer.
 */
const MENTION_BRIEFING =
  "A person corrected your knowledge base. Read the note, check the claim against this project's code, and either fix the page or defend what it says with evidence. Write pages with the session's checked write tool (`memory_write`; `mcp__memory__write` on the memory layer), which runs each `verify:` line before the wiki write. Answer on the MR with `glab mr note -R <project> <iid>`; you have no `mr_comment` tool, no status to set, and no merge to make. Never edit `notes.md`: if a person wants to record something themselves, that file is theirs.";

function blurb(input: IndexerInitialData | undefined): string {
  if (input?.mode === "mention") {
    const projectPath = input.mentionProjectPath ?? input.projectPath ?? "";
    return `You are Ada (indexer). ${MENTION_BRIEFING}\n\nA human mentioned you on MR !${input.mrIid} in project ${projectPath} (id ${
      input.mentionProjectId ?? input.projectId ?? ""
    }): "${input.mrTitle ?? ""}" (${input.mrUrl ?? ""}). Author: ${
      input.author ?? "unknown"
    }. Note: ${input.noteBody ?? ""}`;
  }
  return `You are Ada (indexer). ${indexerDailyBriefing()}`;
}

export function Indexer(options?: { model?: string }) {
  const base = mountAgentBase("indexer", options);
  const input = (base.initial ?? {}) as IndexerInitialData;
  useSkill(indexer);
  useLayerSkill("write-tech-core");
  useLayerSkill("write-tech-spec");
  useLayerSkill("quickpage");
  const ctx = toolContextFromEnv("indexer", {
    projectId: base.projectId,
    projectPath: base.projectPath,
    mrIid: base.mrIid,
  });
  for (const tool of createToolsForRole("indexer", ctx)) {
    useTool(tool);
  }
  return agentInstructions(blurb(input), {
    role: "indexer",
    projectPath: base.projectPath,
    memoryBackend: base.memoryBackend,
    memorySystem: base.memorySystem,
    memoryDigest: base.memoryDigest,
  });
}
Indexer.initialData = indexerInitialDataSchema;
Indexer.agentName = "indexer";
Indexer.durability = roleDurability;
export const onRunCostLimit = runCostLimitNote("indexer");
Indexer.identity = identityForRole("indexer")!;
