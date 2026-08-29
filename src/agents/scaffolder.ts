"use agent";
import { useSkill } from "@flue/runtime";
import brainstorming from "../skills/brainstorming/SKILL.md";
import grilling from "../skills/grilling/SKILL.md";
import scaffolding from "../skills/scaffolding/SKILL.md";
import toSpec from "../skills/to-spec/SKILL.md";
import toTickets from "../skills/to-tickets/SKILL.md";
import {
  agentInstructions,
  kitAgentInitialDataSchema,
  mountAgentRuntime,
} from "./shared.ts";

export function Scaffolder(options?: { model?: string }) {
  const session = mountAgentRuntime("scaffolder", options);
  useSkill(scaffolding);
  useSkill(brainstorming);
  useSkill(grilling);
  useSkill(toSpec);
  useSkill(toTickets);
  return agentInstructions(
    "You are the SlopKit Scaffolder. Extract repository context, question the user about goals and scope, and produce large specs that split into milestones, epics, and tasks. Prefer the `scaffolding` skill; use brainstorming, grilling, to-spec, and to-tickets when they fit.",
    session,
  );
}
Scaffolder.initialData = kitAgentInitialDataSchema;
Scaffolder.agentName = "scaffolder";
