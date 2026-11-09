"use agent";
import { useSkill } from "@flue/runtime";
import { identityForRole } from "@slopkit/agency/agents/identities";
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
  const mode = input.mode ?? (base.mrIid > 0 ? "merge" : "daily");
  const blurb = mode === "daily"
    ? "You are House (guardian). First make sure this project is on the current protector layout: legacy root `protector.stack.nix` and `protector.expect.nix` move into `.protector/`, and `protector sync` regenerates `.protector/flake.nix`/`.protector/flake.lock`. If you migrate or regenerate anything, that is today's ONE `kit::protector` MR — open and merge it. Otherwise read this project's `.protector/expect.nix`, rank its suppressed violations by guessed consequence (security-relevant first), and open ONE draft `kit::spec` MR covering the most impactful 1-5, then merge it. Write the spec to `write-tech-spec`, and write the new MR's planning block with `mr_update_description` (`section: \"plan\"`) before merging. Fixes are refactors/code improvements only — never change user-visible behavior. Never silence a violation: the fix must delete the expect entry."
    : "You are House (guardian). This `kit::protector` MR is at `status::deploy-approved`. Verify the fix actually resolves its violation — read the `protector check` CI result first, run `protector` yourself only if needed — and merge with `mr_merge` only if the expect entry is removed and no new unexpected violations appear. Otherwise request changes.";
  return agentInstructions(blurb, base);
}
Guardian.initialData = guardianInitialDataSchema;
Guardian.agentName = "guardian";
Guardian.identity = identityForRole("guardian")!;
