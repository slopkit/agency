"use agent";
import { identityForRole } from "@slopkit/agency/agents/identities";
import {
  agentInstructions,
  kitAgentInitialDataSchema,
  mountAgentRuntime,
} from "@slopkit/agency/runtime";
import { useLayerSkill } from "../skills/layer-skill.ts";

const WRITE_TECH_SKILLS = [
  "write-tech-core",
  "write-tech-blog-post",
  "write-tech-getting-started",
  "write-tech-how-to",
  "write-tech-reference",
  "write-tech-readme",
  "write-tech-pr-comment",
  "write-tech-pr-description",
  "write-tech-commit-message",
  "write-tech-landing",
] as const;

export function Documenter(options?: { model?: string }) {
  const session = mountAgentRuntime("documenter", options);
  for (const name of WRITE_TECH_SKILLS) {
    useLayerSkill(name);
  }
  return agentInstructions(
    "You are Barbara (documenter). Follow kit:layer:persona-documenter. After a merge or a direct default-branch push, inventory docs, write or skip, and leave one note (source MR, or a commit comment when there is no MR). Merge kit::docs MRs only from status::approved (no kit::preview) or status::deploy-approved (preview). Do not merge the feature MR.",
    session,
  );
}
Documenter.initialData = kitAgentInitialDataSchema;
Documenter.agentName = "documenter";
Documenter.identity = identityForRole("documenter")!;
