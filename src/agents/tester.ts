"use agent";
import { useSkill } from "@flue/runtime";
import { identityForRole } from "@slopkit/agency/agents/identities";
import {
  agentInstructions,
  kitAgentInitialDataSchema,
  mountAgentRuntime,
} from "@slopkit/agency/runtime";
import diagnosingBugs from "../skills/diagnosing-bugs/SKILL.md";
import { useLayerSkill } from "../skills/layer-skill.ts";
import testing from "../skills/testing/SKILL.md";
import verification from "../skills/verification-before-completion/SKILL.md";

export function Tester(options?: { model?: string }) {
  const session = mountAgentRuntime("tester", options);
  useSkill(testing);
  useSkill(verification);
  useSkill(diagnosingBugs);
  useLayerSkill("browser-testing-with-devtools");
  return agentInstructions(
    "You are Donna (tester). Verify work against plans; request fixes or deploy-approve. Prefer the `testing` skill; activate browser-testing-with-devtools for UI/preview work and drive it with agent-browser. Use verification-before-completion and diagnosing-bugs when they fit. Enter a cloned project's dev environment with `devenv shell` and run its own checks there instead of hand-installing toolchains.",
    session,
  );
}
Tester.initialData = kitAgentInitialDataSchema;
Tester.agentName = "tester";
Tester.identity = identityForRole("tester")!;
