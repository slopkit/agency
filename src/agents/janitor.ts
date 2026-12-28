"use agent";
import { useSkill } from "@flue/runtime";
import { identityForRole } from "@slopkit/agency/agents/identities";
import { janitorSurveyBriefing } from "../runtime/daily-briefings.ts";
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
import domainModeling from "../skills/domain-modeling/SKILL.md";
import refactoring from "../skills/refactoring/SKILL.md";
import tdd from "../skills/tdd/SKILL.md";
import verification from "../skills/verification-before-completion/SKILL.md";
import { useLayerSkill } from "../skills/layer-skill.ts";
import mrDescription from "../skills/mr-description/SKILL.md";
import { roleDurability, runCostLimitNote } from "./run-limits.ts";

function mentionBlurb(input: JanitorInitialData): string {
  const mr = input.mrIid ? `MR !${input.mrIid}` : "this MR";
  const title = input.mrTitle ? ` ("${input.mrTitle}")` : "";
  const author = input.author ? ` Author: ${input.author}.` : "";
  const note = input.noteBody ? ` Note: ${input.noteBody}` : "";
  return `You are Winston (janitor). A human mentioned you on ${mr}${title}.${author}${note} Apply the \`refactoring\` skill to this MR's diff and its immediate neighborhood. Push structural fixes to the MR branch with \`git_push_branch\`, explain them with \`mr_comment\`, and do not change this MR's status or merge it. A declared micro-delta is allowed only when you name it in that comment; a public API, config key, or user-visible result is out of scope here. If the useful work is larger than the MR, open a separate planned \`kit::spec\` MR and say so. If this is a \`kit::refactor\` MR, follow the state lane instead.`;
}

/**
 * The standing instruction for the janitor's own `kit::refactor` MR wake.
 *
 * A red pipeline now reaches this lane in every waiting state, so the
 * changes-requested advice is scoped to `deploy-approved` — the only state the
 * status machine lets the janitor request changes from. Earlier, a red pipeline
 * is a fix job: push and wait.
 * `src/agents/mr-blurbs.test.ts` pins that against the status machine.
 */
export function janitorMrBlurb(): string {
  return "You are Winston (janitor). This `kit::refactor` MR is your lane. At `status::ready` or `status::in-progress`, perform the structural change, prove it in the project's own dev shell, and move to `status::ready-for-review`. At `status::changes-requested`, fix the findings and return to ready-for-review. At `status::deploy-approved`, verify the latest pipeline is green and that the diff is still structure plus its declared behavior deltas, then merge with `mr_merge`. If, at `status::deploy-approved`, the pipeline is red or the diff carries an undeclared change, set `status::changes-requested` and say why. In any earlier state a red pipeline is a fix job: push the fix and wait for the next result. Never merge an MR without `kit::refactor`, and never approve or unapprove one in GitLab.";
}

function surveyBlurb(input: JanitorInitialData): string {
  return `You are Winston (janitor). ${janitorSurveyBriefing(input.focus)}`;
}

export function Janitor(options?: { model?: string }) {
  const session = mountAgentRuntime("janitor", options);
  const input = (session.initial ?? {}) as JanitorInitialData;
  useSkill(janitor);
  useSkill(refactoring);
  useSkill(codeReview);
  useSkill(qualityBar);
  useSkill(domainModeling);
  useSkill(tdd);
  useSkill(verification);
  useSkill(diagnosingBugs);
  useLayerSkill("write-tech-core");
  useLayerSkill("write-tech-spec");
  useLayerSkill("write-tech-pr-description");
  useSkill(mrDescription);
  useLayerSkill("write-tech-pr-comment");
  useLayerSkill("write-tech-commit-message");
  useLayerSkill("security-and-hardening");
  useLayerSkill("quickpage");
  const mode = resolveJanitorMode(input, session.mrIid);
  const blurb = mode === "mention"
    ? mentionBlurb(input)
    : mode === "mr"
    ? janitorMrBlurb()
    : surveyBlurb(input);
  return agentInstructions(blurb, session);
}
Janitor.initialData = janitorInitialDataSchema;
Janitor.agentName = "janitor";
Janitor.durability = roleDurability;
export const onRunCostLimit = runCostLimitNote("janitor");
Janitor.identity = identityForRole("janitor")!;
