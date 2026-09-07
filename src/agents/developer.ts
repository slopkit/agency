"use agent";
import { useSkill } from "@flue/runtime";
import { identityForRole } from "@slopkit/agency/agents/identities";
import {
  agentInstructions,
  kitAgentInitialDataSchema,
  mountAgentRuntime,
} from "@slopkit/agency/runtime";
import diagnosingBugs from "../skills/diagnosing-bugs/SKILL.md";
import implement from "../skills/implement/SKILL.md";
import implementing from "../skills/implementing/SKILL.md";
import receivingCodeReview from "../skills/receiving-code-review/SKILL.md";
import tdd from "../skills/tdd/SKILL.md";
import verification from "../skills/verification-before-completion/SKILL.md";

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
