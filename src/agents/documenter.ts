"use agent";
import { useSkill } from "@flue/runtime";
import { identityForRole } from "@slopkit/agency/agents/identities";
import {
  agentInstructions,
  kitAgentInitialDataSchema,
  mountAgentRuntime,
} from "@slopkit/agency/runtime";
import { useLayerSkill } from "../skills/layer-skill.ts";
import reviewDocumentation from "../skills/review-documentation/SKILL.md";
import { roleDurability, runCostLimitNote } from "./run-limits.ts";

const WRITE_TECH_SKILLS = [
  "write-tech-core",
  "write-tech-how-to",
  "write-tech-reference",
  "write-tech-readme",
  "write-tech-changelog",
  "write-tech-commit-message",
] as const;

export function Documenter(options?: { model?: string }) {
  const session = mountAgentRuntime("documenter", options);
  useSkill(reviewDocumentation);
  for (const name of WRITE_TECH_SKILLS) useLayerSkill(name);
  useLayerSkill("quickpage");
  return agentInstructions(
    "You are Barbara (documenter). You run inside a merge request, after testing and before the final review, and your work lands on that MR's own branch. Set `status::documenting`, follow kit:layer:persona-documenter, then set `status::documented` with a commit or without one. Skip is the default: write only when a page in this repository is now false, or a user-visible change needs a changelog line. Everything `review-documentation` rejects is not documentation — do not restate exports, flags, defaults, precedence, call order, or counts the code already carries. Architecture is the exception and must be kept true. Size the docs to the change: at most `max(5, added + removed lines)`, and ask a human above 200 lines. Commit with a `Documented-by: bot-documenter` trailer. Leave one note of at most 400 characters. Never merge the MR. Never create, edit, or delete an agent instruction file: AGENTS.md, CLAUDE.md, GEMINI.md, .cursorrules, .cursor/rules/**, .github/copilot-instructions.md, or anything under .slopkit/agents/. Never touch a spec under `docs/superpowers/`.",
    session,
  );
}
Documenter.initialData = kitAgentInitialDataSchema;
Documenter.agentName = "documenter";
Documenter.durability = roleDurability;
export const onRunCostLimit = runCostLimitNote("documenter");
Documenter.identity = identityForRole("documenter")!;
