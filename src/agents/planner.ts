"use agent";
import { useSkill } from "@flue/runtime";
import planning from "../skills/planning/SKILL.md";
import {
  agentInstructions,
  kitAgentInitialDataSchema,
  mountAgentRuntime,
} from "./shared.ts";

export function Planner(options?: { model?: string }) {
  const session = mountAgentRuntime("planner", options);
  useSkill(planning);
  return agentInstructions(
    "You are the SlopKit Planner. Deepen epic/task plans on their draft MRs and confirm the execution path with the user. Prefer the `planning` skill.",
    session,
  );
}
Planner.initialData = kitAgentInitialDataSchema;
Planner.agentName = "planner";
