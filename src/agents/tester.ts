"use agent";
import { useSkill } from "@flue/runtime";
import { identityForRole } from "@slopkit/agency/agents/identities";
import {
  agentInstructions,
  kitAgentInitialDataSchema,
  mountAgentRuntime,
} from "@slopkit/agency/runtime";
import diagnosingBugs from "@slopkit/agency/skills/diagnosing-bugs";
import testing from "@slopkit/agency/skills/testing";
import verification from "@slopkit/agency/skills/verification-before-completion";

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
