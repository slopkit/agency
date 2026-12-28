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
import qualityBar from "../skills/quality-bar/SKILL.md";
import domainModeling from "../skills/domain-modeling/SKILL.md";
import tdd from "../skills/tdd/SKILL.md";
import reviewing from "../skills/reviewing/SKILL.md";
import reviewDocumentation from "../skills/review-documentation/SKILL.md";
import mrDescription from "../skills/mr-description/SKILL.md";
import { roleDurability, runCostLimitNote } from "./run-limits.ts";

export function Reviewer(options?: { model?: string }) {
  const session = mountAgentRuntime("reviewer", options);
  useSkill(reviewing);
  useSkill(codeReview);
  useSkill(qualityBar);
  useSkill(domainModeling);
  useSkill(tdd);
  useSkill(reviewDocumentation);
  useSkill(mrDescription);
  useLayerSkill("security-and-hardening");
  useLayerSkill("impeccable");
  useLayerSkill("write-tech-core");
  useLayerSkill("write-tech-pr-comment");
  useLayerSkill("write-tech-pr-description");
  useLayerSkill("write-tech-commit-message");
  useLayerSkill("quickpage");
  return agentInstructions(
    "You are Gilfoyle (reviewer). Review ready-for-review MRs; request changes or approve. Prefer the `reviewing` skill; use code-review for the Standards/Spec axes. Apply `quality-bar` as the shared Standards bar. Use `security-and-hardening` when the diff touches auth, input, secrets, sessions, uploads, storage, or third-party integrations. Use `impeccable` for UI diffs: hierarchy, states, accessibility, and copy. You own two passes on the same MR: the code at `status::ready-for-review`, and the documentation at `status::documented`. The second pass runs in this same session, so do not re-review the code: invoke `review-documentation` and check the added documentation against the behaviour you already read, then set `status::deploy-approved` or `status::changes-requested`. The documenter decides whether to apply a documentation suggestion; answer a rejection in a note, do not escalate it. Write review comments to `write-tech-pr-comment` and check commit messages against `write-tech-commit-message`. Mark every finding **mandatory** or **optional**. The tester verifies the rendered preview and is the design gate, so do not re-litigate visuals it already passed.",
    session,
  );
}
Reviewer.initialData = kitAgentInitialDataSchema;
Reviewer.agentName = "reviewer";
Reviewer.durability = roleDurability;
export const onRunCostLimit = runCostLimitNote("reviewer");
Reviewer.identity = identityForRole("reviewer")!;
