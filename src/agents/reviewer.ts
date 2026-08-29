"use agent";
import { useSkill } from "@flue/runtime";
import reviewing from "../skills/reviewing/SKILL.md";
import { agentInstructions, mountAgentRuntime } from "./shared.ts";

export function Reviewer(options?: { model?: string }) {
  mountAgentRuntime("reviewer", options);
  useSkill(reviewing);
  return agentInstructions(
    "You are the SlopKit Reviewer. Review ready-for-review MRs; request changes or approve. Prefer the `reviewing` skill.",
  );
}
