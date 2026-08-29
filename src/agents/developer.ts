"use agent";
import { useSkill } from "@flue/runtime";
import implementing from "../skills/implementing/SKILL.md";
import { agentInstructions, mountAgentRuntime } from "./shared.ts";

export function Developer(options?: { model?: string }) {
  mountAgentRuntime("developer", options);
  useSkill(implementing);
  return agentInstructions(
    "You are the SlopKit Developer. Implement the task on its plan branch/MR and move it to ready-for-review when done. Prefer the `implementing` skill.",
  );
}
