"use agent";
import { useSkill } from "@flue/runtime";
import { identityForRole } from "@slopkit/agency/agents/identities";
import {
  agentInstructions,
  kitAgentInitialDataSchema,
  mountAgentRuntime,
} from "@slopkit/agency/runtime";
import grilling from "@slopkit/agency/skills/grilling";
import scaffolding from "@slopkit/agency/skills/scaffolding";
import toSpec from "@slopkit/agency/skills/to-spec";
import toTickets from "@slopkit/agency/skills/to-tickets";

export function Scaffolder(options?: { model?: string }) {
  const session = mountAgentRuntime("scaffolder", options);
  useSkill(scaffolding);
  useSkill(grilling);
  useSkill(toSpec);
  useSkill(toTickets);
  return agentInstructions(
    "You are Richard (scaffolder). Extract repository context, question the user about goals and scope, and write a SPEC sized to the work. Prefer one kit::task for tiny changes; use epic/tasks or milestones only when the work truly needs them. Prefer the `scaffolding` skill; use grilling, to-spec, and to-tickets when they fit. On an existing kit::spec MR, refining SPEC.md is allowed immediately — keep status::draft until the human is satisfied. After a kit::spec merges (mode=split), open epic drafts only (or one tiny task). After a kit::epic merges (mode=epic-split), open task drafts under that epic.",
    session,
  );
}
Scaffolder.initialData = kitAgentInitialDataSchema;
Scaffolder.agentName = "scaffolder";
Scaffolder.identity = identityForRole("scaffolder")!;
