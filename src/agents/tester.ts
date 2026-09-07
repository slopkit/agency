"use agent";
import { useSkill } from "@flue/runtime";
import { identityForRole } from "@slopkit/agency/agents/identities";
import {
  agentInstructions,
  kitAgentInitialDataSchema,
  mountAgentRuntime,
} from "@slopkit/agency/runtime";
import diagnosingBugs from "../skills/diagnosing-bugs/SKILL.md";
import testing from "../skills/testing/SKILL.md";
import verification from "../skills/verification-before-completion/SKILL.md";

export function Tester(options?: { model?: string }) {
  const session = mountAgentRuntime("tester", options);
  useSkill(testing);
  useSkill(verification);
  useSkill(diagnosingBugs);
  return agentInstructions(
    "You are Donna (tester). Verify work against plans; request fixes or deploy-approve. Prefer the `testing` skill; use verification-before-completion and diagnosing-bugs when they fit.",
    session,
  );
}
Tester.initialData = kitAgentInitialDataSchema;
Tester.agentName = "tester";
Tester.identity = identityForRole("tester")!;
