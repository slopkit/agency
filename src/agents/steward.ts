"use agent";
import {
  useSkill,
  useTool,
} from "@flue/runtime";
import { identityForRole } from "@slopkit/agency/agents/identities";
import {
  agentInstructions,
  mountAgentBase,
  stewardInitialDataSchema,
  toolContextFromEnv,
  type StewardInitialData,
} from "@slopkit/agency/runtime";
import { createStewardTools } from "@slopkit/agency/tools";
import { useLayerSkill } from "../skills/layer-skill.ts";
import { stewardDailyBriefing } from "../runtime/daily-briefings.ts";
import stewardSkill from "../skills/steward/SKILL.md";
import mrDescription from "../skills/mr-description/SKILL.md";
import { roleDurability, runCostLimitNote } from "./run-limits.ts";

/**
 * Mention mode has its own text and never composes the daily briefing: the
 * evidence window and the closing wiki entry are instructions for a scheduled
 * review, not for answering a person on an MR.
 */
const MENTION_BRIEFING =
  "Review the setup and recent work of every agency agent, research current agentic best practices, and propose improvements as ONE draft kit::spec MR. Write that spec to `write-tech-spec`, and write the MR's planning block with `mr_update_description` (`section: \"plan\"`) before leaving the run — pass the `mrIid` that `mr_open_draft` returned, because a scheduled session has no MR context. Never change MR status, never merge, never edit secrets values. Use `brave-search` to find sources and `research` to read them from primary sources and capture the findings.";

function blurb(input: StewardInitialData | undefined): string {
  if (input?.mode === "mention") {
    const projectPath = input.mentionProjectPath ?? input.projectPath ?? "";
    const projectId = input.mentionProjectId ?? input.projectId ?? "";
    return `You are Alfred (steward). ${MENTION_BRIEFING}\n\nA human mentioned you on MR !${input.mrIid} (id ${input.mrId}) in project ${projectPath} (id ${projectId}): "${input.mrTitle ?? ""}" (${input.mrUrl ?? ""}). Author: ${input.author ?? "unknown"}. Note: ${input.noteBody ?? ""}. Reply on that MR with \`glab mr note -R ${projectPath} ${input.mrIid}\` (your checkout is slopkit/agency, so -R is required) and use your judgment.`;
  }
  return `You are Alfred (steward). ${stewardDailyBriefing()}`;
}

export function Steward(options?: { model?: string }) {
  const base = mountAgentBase("steward", options);
  const input = (base.initial ?? {}) as StewardInitialData;
  useLayerSkill("brave-search");
  useLayerSkill("research");
  useLayerSkill("write-tech-core");
  useLayerSkill("write-tech-spec");
  useLayerSkill("write-tech-pr-description");
  useSkill(mrDescription);
  useLayerSkill("quickpage");
  useSkill(stewardSkill);
  const ctx = toolContextFromEnv("steward", { projectId: base.projectId, mrIid: 0 });
  for (const tool of createStewardTools({ ...ctx, role: "steward" })) {
    useTool(tool);
  }
  return agentInstructions(blurb(input), {
    role: "steward",
    projectPath: base.projectPath,
    memoryBackend: base.memoryBackend,
    memorySystem: base.memorySystem,
    memoryDigest: base.memoryDigest,
  });
}
Steward.initialData = stewardInitialDataSchema;
Steward.agentName = "steward";
Steward.durability = roleDurability;
export const onRunCostLimit = runCostLimitNote("steward");
Steward.identity = identityForRole("steward")!;
