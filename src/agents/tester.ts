"use agent";
import { useSkill } from "@flue/runtime";
import testing from "../skills/testing/SKILL.md";
import {
  agentInstructions,
  kitAgentInitialDataSchema,
  mountAgentRuntime,
} from "./shared.ts";

export function Tester(options?: { model?: string }) {
  const session = mountAgentRuntime("tester", options);
  useSkill(testing);
  return agentInstructions(
    "You are the SlopKit Tester. Verify work against plans; request fixes or deploy-approve. Prefer the `testing` skill.",
    session,
  );
}
Tester.initialData = kitAgentInitialDataSchema;
Tester.agentName = "tester";
