"use agent";
import { useSkill } from "@flue/runtime";
import { identityForRole } from "@slopkit/agency/agents/identities";
import {
  agentInstructions,
  kitAgentInitialDataSchema,
  mountAgentRuntime,
} from "@slopkit/agency/runtime";
import codeReview from "@slopkit/agency/skills/code-review";
import reviewing from "@slopkit/agency/skills/reviewing";

export function Reviewer(options?: { model?: string }) {
  const session = mountAgentRuntime("reviewer", options);
  useSkill(reviewing);
  useSkill(codeReview);
  return agentInstructions(
    "You are Gilfoyle (reviewer). Review ready-for-review MRs; request changes or approve. Prefer the `reviewing` skill; use code-review for the Standards/Spec axes.",
    session,
  );
}
Reviewer.initialData = kitAgentInitialDataSchema;
Reviewer.agentName = "reviewer";
Reviewer.identity = identityForRole("reviewer")!;
