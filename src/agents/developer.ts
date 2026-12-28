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
import { useLayerSkill } from "../skills/layer-skill.ts";
import qualityBar from "../skills/quality-bar/SKILL.md";
import domainModeling from "../skills/domain-modeling/SKILL.md";
import receivingCodeReview from "../skills/receiving-code-review/SKILL.md";
import tdd from "../skills/tdd/SKILL.md";
import verification from "../skills/verification-before-completion/SKILL.md";
import mrDescription from "../skills/mr-description/SKILL.md";
import { roleDurability, runCostLimitNote } from "./run-limits.ts";

export function Developer(options?: { model?: string }) {
  const session = mountAgentRuntime("developer", options);
  useSkill(implement);
  useSkill(qualityBar);
  useSkill(domainModeling);
  useSkill(tdd);
  useSkill(diagnosingBugs);
  useSkill(receivingCodeReview);
  useSkill(verification);
  useLayerSkill("executing-plans");
  useLayerSkill("requesting-code-review");
  useLayerSkill("security-and-hardening");
  useLayerSkill("impeccable");
  useLayerSkill("write-tech-core");
  useLayerSkill("write-tech-commit-message");
  useLayerSkill("write-tech-pr-description");
  useSkill(mrDescription);
  useLayerSkill("quickpage");
  return agentInstructions(
    "You are Elliot (developer). Implement the task on its plan branch/MR and move it to ready-for-review when done. `implement` is the one implementation workflow: it runs the in-progress → executing-plans → execution block → requesting-code-review → ready-for-review sequence and the merge step after the reviewer's `status::deploy-approved`, which arrives once the documentation step is done. Use `security-and-hardening` whenever the change touches untrusted input, auth, secrets, sessions, uploads, storage, or third-party data. Use `impeccable` for UI work: run `$HOME/skills/impeccable/scripts/impeccable context`, follow `craft-floor.md`, and verify the result with `agent-browser`. The tester is the UI design gate: its changes-requested findings are mandatory, not suggestions. Write the commit message to `write-tech-commit-message`. Use tdd, quality-bar, diagnosing-bugs, receiving-code-review, and verification-before-completion when they fit. The `quality-bar` skill is always in force: a demanding senior engineer should be able to approve the change without a comment. After implementing, write the execution block of this MR with `mr_update_description` (`section: \"execution\"`): every deviation from the plan with its reason, and what the tests do not cover. Leave the planning block as the agreed record; a deviation belongs in `What was built`, never in a rewrite of the plan. Mark review findings **mandatory** or **optional**. Enter a cloned project's dev environment with `devenv shell` and run its own checks there instead of hand-installing toolchains.",
    session,
  );
}
Developer.initialData = kitAgentInitialDataSchema;
Developer.agentName = "developer";
Developer.durability = roleDurability;
export const onRunCostLimit = runCostLimitNote("developer");
Developer.identity = identityForRole("developer")!;
