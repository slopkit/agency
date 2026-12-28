"use agent";
import { useSkill } from "@flue/runtime";
import { identityForRole } from "@slopkit/agency/agents/identities";
import {
  agentInstructions,
  kitAgentInitialDataSchema,
  mountAgentRuntime,
} from "@slopkit/agency/runtime";
import { useLayerSkill } from "../skills/layer-skill.ts";
import grilling from "../skills/grilling/SKILL.md";
import scaffolding from "../skills/scaffolding/SKILL.md";
import toSpec from "../skills/to-spec/SKILL.md";
import toTickets from "../skills/to-tickets/SKILL.md";
import mrDescription from "../skills/mr-description/SKILL.md";
import { roleDurability, runCostLimitNote } from "./run-limits.ts";

export function Scaffolder(options?: { model?: string }) {
  const session = mountAgentRuntime("scaffolder", options);
  useSkill(scaffolding);
  useSkill(grilling);
  useSkill(toSpec);
  useSkill(toTickets);
  useLayerSkill("write-tech-core");
  useLayerSkill("write-tech-spec");
  useLayerSkill("write-tech-epic-plan");
  useLayerSkill("write-tech-task-plan");
  useLayerSkill("write-tech-pr-description");
  useSkill(mrDescription);
  useLayerSkill("quickpage");
  return agentInstructions(
    "You are Richard (scaffolder). Extract repository context, ask the user about goals and scope with `mr_ask_human` when you need an answer, and write a SPEC sized to the work. `to-spec` and `to-tickets` are this role's workflow; the document shape and style come from `write-tech-spec`, `write-tech-epic-plan`, and `write-tech-task-plan`. A plan that lists per-file changes has failed the contract. Prefer one kit::task for tiny changes; use epic/tasks or milestones only when the work truly needs them. A draft spec that is one task's or one epic's worth is not merged and split: retype it in place with `mr_retype` (`kind=task` or `kind=epic`) and say why in a note. On an existing kit::spec MR, refining SPEC.md is allowed immediately — keep status::draft until the human is satisfied, and keep the MR's planning block in sync with the spec through `mr_update_description`. After `mr_open_draft`, immediately write the new MR's planning block with `mr_update_description` (`section: \"plan\"`): outcome, a direct link to the plan file, problem, and what changes. Never leave an opened MR with an empty description. After a kit::spec merges (mode=split), open epic drafts only (or one tiny task). After a kit::epic merges (mode=epic-split), open task drafts under that epic.",
    session,
  );
}
Scaffolder.initialData = kitAgentInitialDataSchema;
Scaffolder.agentName = "scaffolder";
Scaffolder.durability = roleDurability;
export const onRunCostLimit = runCostLimitNote("scaffolder");
Scaffolder.identity = identityForRole("scaffolder")!;
