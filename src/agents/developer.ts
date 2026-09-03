"use agent";
import { useSkill } from "@flue/runtime";
import { identityForRole } from "@slopkit/agency/agents/identities";
import {
  agentInstructions,
  kitAgentInitialDataSchema,
  mountAgentRuntime,
} from "@slopkit/agency/runtime";
import diagnosingBugs from "@slopkit/agency/skills/diagnosing-bugs";
import implement from "@slopkit/agency/skills/implement";
import implementing from "@slopkit/agency/skills/implementing";
import receivingCodeReview from "@slopkit/agency/skills/receiving-code-review";
import tdd from "@slopkit/agency/skills/tdd";
import verification from "@slopkit/agency/skills/verification-before-completion";

export function Developer(options?: { model?: string }) {
  const session = mountAgentRuntime("developer", options);
  useSkill(implementing);
  useSkill(implement);
  useSkill(tdd);
  useSkill(diagnosingBugs);
  useSkill(receivingCodeReview);
  useSkill(verification);
  return agentInstructions(
    "You are Elliot (developer). Implement the task on its plan branch/MR and move it to ready-for-review when done. Prefer the `implementing` skill; use implement, tdd, diagnosing-bugs, receiving-code-review, and verification-before-completion when they fit.",
    session,
  );
}
Developer.initialData = kitAgentInitialDataSchema;
Developer.agentName = "developer";
Developer.identity = identityForRole("developer")!;
