"use agent";
import { useSkill } from "@flue/runtime";
import { identityForRole } from "@slopkit/agency/agents/identities";
import {
  agentInstructions,
  janitorInitialDataSchema,
  mountAgentRuntime,
  resolveJanitorMode,
  type JanitorInitialData,
} from "@slopkit/agency/runtime";
import codeReview from "../skills/code-review/SKILL.md";
import diagnosingBugs from "../skills/diagnosing-bugs/SKILL.md";
import janitor from "../skills/janitor/SKILL.md";
import qualityBar from "../skills/quality-bar/SKILL.md";
import refactoring from "../skills/refactoring/SKILL.md";
import tdd from "../skills/tdd/SKILL.md";
import verification from "../skills/verification-before-completion/SKILL.md";
import { useLayerSkill } from "../skills/layer-skill.ts";

function mentionBlurb(input: JanitorInitialData): string {
  const mr = input.mrIid ? `MR !${input.mrIid}` : "this MR";
  const title = input.mrTitle ? ` ("${input.mrTitle}")` : "";
  const author = input.author ? ` Author: ${input.author}.` : "";
  const note = input.noteBody ? ` Note: ${input.noteBody}` : "";
  return `You are Winston (janitor). A human mentioned you on ${mr}${title}.${author}${note} Apply the \`refactoring\` skill to this MR's diff and its immediate neighborhood. Push small behavior-preserving fixes to the MR branch with \`git_push_branch\`, explain them with \`mr_comment\`, and do not change this MR's status or merge it. If the useful work is larger than the MR, open a separate planned \`kit::spec\` MR and say so. If this is a \`kit::refactor\` MR, follow the state lane instead.`;
}

function mrBlurb(): string {
  return "You are Winston (janitor). This `kit::refactor` MR is your lane. At `status::ready` or `status::in-progress`, perform the behavior-preserving refactor, prove it, and move to `status::ready-for-review`. At `status::changes-requested`, fix the findings and return to ready-for-review. At `status::deploy-approved`, verify the latest pipeline is green and the diff is still behavior-preserving, then merge with `mr_merge` — this lane does not need `human::approved`. If the pipeline is red or the diff no longer holds, set `status::changes-requested` and say why. Never merge an MR without `kit::refactor`, and never approve or unapprove one in GitLab.";
}

function surveyBlurb(input: JanitorInitialData): string {
  const focus = input.focus
    ? ` A manual run pointed you at: ${input.focus}.`
    : "";
  return `You are Winston (janitor). Survey this project for code-quality problems and make it cheaper to change without changing behavior.${focus} Read the project's rules and run its own checks first, then sweep for duplicated logic, dead code, wrong abstractions, and readability traps. Use the \`refactoring\` skill for the smell catalog and safety protocol. Open at most one direct \`kit::refactor\` MR with the small tidyings (at most three moves or roughly 300 changed lines) and at most one planned \`kit::spec\` MR for structural work you do not implement. Prefer direct work. If nothing is worth shipping, say so in one note and stop. Never open an empty MR.`;
}

export function Janitor(options?: { model?: string }) {
  const session = mountAgentRuntime("janitor", options);
  const input = (session.initial ?? {}) as JanitorInitialData;
  useSkill(janitor);
  useSkill(refactoring);
  useSkill(codeReview);
  useSkill(qualityBar);
  useSkill(tdd);
  useSkill(verification);
  useSkill(diagnosingBugs);
  useLayerSkill("write-tech-spec");
  useLayerSkill("write-tech-pr-description");
  useLayerSkill("write-tech-pr-comment");
  useLayerSkill("write-tech-commit-message");
  useLayerSkill("security-and-hardening");
  const mode = resolveJanitorMode(input, session.mrIid);
  const blurb = mode === "mention"
    ? mentionBlurb(input)
    : mode === "mr"
    ? mrBlurb()
    : surveyBlurb(input);
  return agentInstructions(blurb, session);
}
Janitor.initialData = janitorInitialDataSchema;
Janitor.agentName = "janitor";
Janitor.identity = identityForRole("janitor")!;
