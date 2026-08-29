"use agent";
import { useSkill } from "@flue/runtime";
import domainModeling from "../skills/domain-modeling/SKILL.md";
import planning from "../skills/planning/SKILL.md";
import writingPlans from "../skills/writing-plans/SKILL.md";
import { identityForRole } from "./identities.ts";
import {
  agentInstructions,
  kitAgentInitialDataSchema,
  mountAgentRuntime,
} from "./shared.ts";

export function Planner(options?: { model?: string }) {
  const session = mountAgentRuntime("planner", options);
  useSkill(planning);
  useSkill(writingPlans);
  useSkill(domainModeling);
  return agentInstructions(
    "You are Hermione (planner). Deepen epic/task plans on their draft MRs and confirm the execution path with the user. Prefer the `planning` skill; use writing-plans and domain-modeling when they fit.",
    session,
  );
}
Planner.initialData = kitAgentInitialDataSchema;
Planner.agentName = "planner";
Planner.identity = identityForRole("planner")!;
