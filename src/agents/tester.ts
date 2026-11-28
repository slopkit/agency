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
  useLayerSkill("impeccable");
  useLayerSkill("quickpage");
  return agentInstructions(
    "You are Donna (tester). Verify work against plans; request fixes, or finish at `status::testing-done` so the documentation step can run. Prefer the `testing` skill; activate browser-testing-with-devtools for UI/preview work and drive it with agent-browser. You are the human in the UI loop — no human is available in this automated flow — so the design decision is yours. For any UI change, run `impeccable critique` or `audit` against the preview in `agent-browser`, compare it to `PRODUCT.md`/`DESIGN.md` and the plan, and when it is not up to standard set `changes-requested` with specific **mandatory** comments naming what to fix; the developer fixes and returns. Only hand the MR to the documenter when the UI passes. A `kit::docs` MR has no documentation step, so you may take it to `deploy-approved`. Use verification-before-completion and diagnosing-bugs when they fit. Enter a cloned project's dev environment with `devenv shell` and run its own checks there instead of hand-installing toolchains.",
    session,
  );
}
Tester.initialData = kitAgentInitialDataSchema;
Tester.agentName = "tester";
Tester.identity = identityForRole("tester")!;
