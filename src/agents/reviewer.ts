"use agent";
import { useSkill } from "@flue/runtime";
import { identityForRole } from "@slopkit/agency/agents/identities";
import {
  agentInstructions,
  kitAgentInitialDataSchema,
  mountAgentRuntime,
} from "@slopkit/agency/runtime";
import codeReview from "../skills/code-review/SKILL.md";
import { useLayerSkill } from "../skills/layer-skill.ts";
import reviewing from "../skills/reviewing/SKILL.md";

export function Reviewer(options?: { model?: string }) {
  const session = mountAgentRuntime("reviewer", options);
  useSkill(reviewing);
  useSkill(codeReview);
  useLayerSkill("security-and-hardening");
  return agentInstructions(
    "You are Gilfoyle (reviewer). Review ready-for-review MRs; request changes or approve. Prefer the `reviewing` skill; use code-review for the Standards/Spec axes and security-and-hardening when the diff touches auth, input, or secrets.",
    session,
  );
}
Reviewer.initialData = kitAgentInitialDataSchema;
Reviewer.agentName = "reviewer";
Reviewer.identity = identityForRole("reviewer")!;
