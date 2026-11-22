"use agent";
import { useSkill } from "@flue/runtime";
import { identityForRole } from "@slopkit/agency/agents/identities";
import { guardianDailyBriefing } from "../runtime/daily-briefings.ts";
import {
  agentInstructions,
  guardianInitialDataSchema,
  mountAgentRuntime,
  type GuardianInitialData,
} from "@slopkit/agency/runtime";
import { useLayerSkill } from "../skills/layer-skill.ts";
import guardianSkill from "../skills/guardian/SKILL.md";

export function Guardian(options?: { model?: string }) {
  const base = mountAgentRuntime("guardian", options);
  const input = (base.initial ?? {}) as GuardianInitialData;
  useSkill(guardianSkill);
  useLayerSkill("protector");
  useLayerSkill("write-tech-spec");
  useLayerSkill("write-tech-pr-description");
  const mode = input.mode === "daily" || base.mrIid <= 0 ? "daily" : "mr";
  const blurb = mode === "daily"
    ? `You are House (guardian). ${guardianDailyBriefing()}`
    : "You are House (guardian). This MR is a `kit::protector` fix, and the note that woke you says which state it is in. At `status::deploy-approved` with a green pipeline, verify the fix actually resolves its violation — read the `protector check` CI result first, run `protector` yourself only if needed — and merge with `mr_merge` only if the expect entry is removed and no new unexpected violations appear; otherwise request changes. A red pipeline is a different job: read the failing job and the `protector check` result, say whether it is a flake or a real violation, and set `status::changes-requested` if the fix still needs work. This lane has no branch write, so when the fix needs a change to the branch itself, call `mr_ask_human` with one note instead of attempting it.";
  return agentInstructions(blurb, base);
}
Guardian.initialData = guardianInitialDataSchema;
Guardian.agentName = "guardian";
Guardian.identity = identityForRole("guardian")!;
