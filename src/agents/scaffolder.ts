"use agent";
import { useSkill } from "@flue/runtime";
import grilling from "../skills/grilling/SKILL.md";
import scaffolding from "../skills/scaffolding/SKILL.md";
import toSpec from "../skills/to-spec/SKILL.md";
import toTickets from "../skills/to-tickets/SKILL.md";
import { identityForRole } from "./identities.ts";
import {
  agentInstructions,
  kitAgentInitialDataSchema,
  mountAgentRuntime,
} from "./shared.ts";

export function Scaffolder(options?: { model?: string }) {
  const session = mountAgentRuntime("scaffolder", options);
  useSkill(scaffolding);
  useSkill(grilling);
  useSkill(toSpec);
  useSkill(toTickets);
  return agentInstructions(
    "You are Richard (scaffolder). Extract repository context, question the user about goals and scope, and produce large specs that split into milestones, epics, and tasks. Prefer the `scaffolding` skill; use grilling, to-spec, and to-tickets when they fit. On an existing kit::spec MR, refining SPEC.md is allowed immediately — keep status::draft until the human is satisfied.",
    session,
  );
}
Scaffolder.initialData = kitAgentInitialDataSchema;
Scaffolder.agentName = "scaffolder";
Scaffolder.identity = identityForRole("scaffolder")!;
