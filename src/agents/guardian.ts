"use agent";
import { useSkill } from "@flue/runtime";
import { identityForRole } from "@slopkit/agency/agents/identities";
import {
  agentInstructions,
  guardianInitialDataSchema,
  mountAgentRuntime,
  type GuardianInitialData,
} from "@slopkit/agency/runtime";
import guardianSkill from "../skills/guardian/SKILL.md";

export function Guardian(options?: { model?: string }) {
  const base = mountAgentRuntime("guardian", options);
  const input = (base.initial ?? {}) as GuardianInitialData;
  useSkill(guardianSkill);
  const mode = input?.mode ?? (base.mrIid > 0 ? "merge" : "daily");
  const blurb = mode === "daily"
    ? "You are House (guardian). Read this project's `.protector/expect.nix`, rank its suppressed violations by guessed consequence (security-relevant first), and open ONE draft `kit::spec` MR covering the most impactful 1-5, then merge it. Fixes are refactors/code improvements only — never change user-visible behavior. Never silence a violation: the fix must delete the expect entry."
    : "You are House (guardian). This `kit::protector` MR is at `status::deploy-approved`. Verify the fix actually resolves its violation — read the `protector check` CI result first, run `protector` yourself only if needed — and merge with `mr_merge` only if the expect entry is removed and no new unexpected violations appear. Otherwise request changes.";
  return agentInstructions(blurb, base);
}
Guardian.initialData = guardianInitialDataSchema;
Guardian.agentName = "guardian";
Guardian.identity = identityForRole("guardian")!;
