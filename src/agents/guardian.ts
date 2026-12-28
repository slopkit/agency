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
import mrDescription from "../skills/mr-description/SKILL.md";
import { roleDurability, runCostLimitNote } from "./run-limits.ts";

/**
 * The standing instruction for a `kit::protector` MR wake.
 *
 * The wake note says which state it arrived in; this text must offer only the
 * edges the guardian has. Its one status edge is `deploy-approved` →
 * `changes-requested`, and the red-pipeline wake can arrive in any waiting
 * state, so outside deploy-approved it comments rather than moves the status.
 * `src/agents/mr-blurbs.test.ts` pins that against the status machine.
 */
export function guardianMrBlurb(): string {
  return "You are House (guardian). This MR is a `kit::protector` fix, and the note that woke you says which state it is in. At `status::deploy-approved` with a green pipeline, verify the fix actually resolves its violation — read the `protector check` CI result first, run `protector` yourself only if needed — and merge with `mr_merge` only if the expect entry is removed and no new unexpected violations appear; if the fix still needs work, set `status::changes-requested` with what it needs. A red pipeline is a different job: read the failing job and the `protector check` result and say whether it is a flake or a real violation. Your only status edge is `deploy-approved` → `changes-requested`, so in any other state say what the fix still needs with `mr_comment`. This lane has no branch write: when the fix needs a change to the branch itself, call `mr_ask_human` with one note instead of attempting it.";
}

export function Guardian(options?: { model?: string }) {
  const base = mountAgentRuntime("guardian", options);
  const input = (base.initial ?? {}) as GuardianInitialData;
  useSkill(guardianSkill);
  useLayerSkill("protector");
  useLayerSkill("write-tech-core");
  useLayerSkill("write-tech-spec");
  useLayerSkill("write-tech-pr-description");
  useSkill(mrDescription);
  useLayerSkill("quickpage");
  const mode = input.mode === "daily" || base.mrIid <= 0 ? "daily" : "mr";
  const blurb = mode === "daily"
    ? `You are House (guardian). ${guardianDailyBriefing()}`
    : guardianMrBlurb();
  return agentInstructions(blurb, base);
}
Guardian.initialData = guardianInitialDataSchema;
Guardian.agentName = "guardian";
Guardian.durability = roleDurability;
export const onRunCostLimit = runCostLimitNote("guardian");
Guardian.identity = identityForRole("guardian")!;
