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
import stewardSkill from "../skills/steward/SKILL.md";

function blurb(input: StewardInitialData | undefined): string {
  const base =
    "You are Alfred (steward). Review the setup and recent work of every agency agent, research current agentic best practices, and propose improvements as ONE draft kit::spec MR. Never change MR status, never merge, never edit secrets values. Use the brave-search skill for research.";
  if (input?.mode === "mention") {
    return `${base}\n\nA human mentioned you on MR !${input.mrIid} (id ${input.mrId}) in project ${input.projectPath ?? ""}: "${input.mrTitle ?? ""}" (${input.mrUrl ?? ""}). Author: ${input.author ?? "unknown"}. Note: ${input.noteBody ?? ""}. Reply on that MR with \`glab mr note\` and use your judgment.`;
  }
  return base;
}

export function Steward(options?: { model?: string }) {
  const base = mountAgentBase("steward", options);
  const input = (base.initial ?? {}) as StewardInitialData;
  useLayerSkill("brave-search");
  useSkill(stewardSkill);
  const ctx = toolContextFromEnv("steward", { projectId: base.projectId, mrIid: 0 });
  for (const tool of createStewardTools({ ...ctx, role: "steward" })) {
    useTool(tool);
  }
  return agentInstructions(blurb(input), {
    round: base.round,
    notes: base.notes,
    role: "steward",
  });
}
Steward.initialData = stewardInitialDataSchema;
Steward.agentName = "steward";
Steward.identity = identityForRole("steward")!;
