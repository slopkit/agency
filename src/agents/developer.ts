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
import { useLayerSkill } from "../skills/layer-skill.ts";
import qualityBar from "../skills/quality-bar/SKILL.md";
import receivingCodeReview from "../skills/receiving-code-review/SKILL.md";
import tdd from "../skills/tdd/SKILL.md";
import verification from "../skills/verification-before-completion/SKILL.md";

export function Developer(options?: { model?: string }) {
  const session = mountAgentRuntime("developer", options);
  useSkill(implementing);
  useSkill(implement);
  useSkill(qualityBar);
  useSkill(tdd);
  useSkill(diagnosingBugs);
  useSkill(receivingCodeReview);
  useSkill(verification);
  useLayerSkill("executing-plans");
  useLayerSkill("requesting-code-review");
  useLayerSkill("write-tech-pr-description");
  return agentInstructions(
    "You are Elliot (developer). Implement the task on its plan branch/MR and move it to ready-for-review when done. After tester `status::deploy-approved`, merge with `mr_merge` only when the latest pipeline is green; if CI failed, fix it first. If GitLab reports conflicts, merge the target branch into this MR, resolve, push, wait for green, then merge. Prefer the `implementing` skill; activate executing-plans and requesting-code-review from that skill. Use implement, tdd, diagnosing-bugs, receiving-code-review, and verification-before-completion when they fit. The `quality-bar` skill is always in force: a demanding senior engineer should be able to approve the change without a comment. After implementing, write the execution block of this MR with `mr_update_description` (`section: \"execution\"`): what was built, every deviation from the plan with its reason, and proof. Leave the planning block as the agreed record; a deviation belongs in `What was built`, never in a rewrite of the plan. Enter a cloned project's dev environment with `devenv shell` and run its own checks there instead of hand-installing toolchains.",
    session,
  );
}
Developer.initialData = kitAgentInitialDataSchema;
Developer.agentName = "developer";
Developer.identity = identityForRole("developer")!;
