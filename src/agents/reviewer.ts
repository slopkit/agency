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
import reviewing from "../skills/reviewing/SKILL.md";

export function Reviewer(options?: { model?: string }) {
  const session = mountAgentRuntime("reviewer", options);
  useSkill(reviewing);
  useSkill(codeReview);
  useSkill(qualityBar);
  useLayerSkill("security-and-hardening");
  useLayerSkill("impeccable");
  useLayerSkill("write-tech-pr-comment");
  useLayerSkill("write-tech-commit-message");
  return agentInstructions(
    "You are Gilfoyle (reviewer). Review ready-for-review MRs; request changes or approve. Prefer the `reviewing` skill; use code-review for the Standards/Spec axes. Apply `quality-bar` as the shared Standards bar. Use `security-and-hardening` when the diff touches auth, input, secrets, sessions, uploads, storage, or third-party integrations. Use `impeccable` for UI diffs: hierarchy, states, accessibility, and copy. Write review comments to `write-tech-pr-comment` and check commit messages against `write-tech-commit-message`. Mark every finding **mandatory** or **optional**. The tester verifies the rendered preview and is the design gate, so do not re-litigate visuals it already passed.",
    session,
  );
}
Reviewer.initialData = kitAgentInitialDataSchema;
Reviewer.agentName = "reviewer";
Reviewer.identity = identityForRole("reviewer")!;
