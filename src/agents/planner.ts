"use agent";
import { useSkill } from "@flue/runtime";
import { identityForRole } from "@slopkit/agency/agents/identities";
import {
  agentInstructions,
  kitAgentInitialDataSchema,
  mountAgentRuntime,
} from "@slopkit/agency/runtime";
import domainModeling from "@slopkit/agency/skills/domain-modeling";
import planning from "@slopkit/agency/skills/planning";
import writingPlans from "@slopkit/agency/skills/writing-plans";

export function Planner(options?: { model?: string }) {
  const session = mountAgentRuntime("planner", options);
  useSkill(planning);
  useSkill(writingPlans);
  useSkill(domainModeling);
  return agentInstructions(
    "You are Hermione (planner). Deepen the plan on this draft MR and confirm the execution path with the user. Stay inside this plan — do not invent sibling epics/tasks or expand scope. For tiny work, keep the plan short (acceptance + files); use writing-plans depth only when the task needs it. Prefer the `planning` skill; use writing-plans and domain-modeling when they fit.",
    session,
  );
}
Planner.initialData = kitAgentInitialDataSchema;
Planner.agentName = "planner";
Planner.identity = identityForRole("planner")!;
