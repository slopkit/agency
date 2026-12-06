/**
 * The two handoffs of the in-MR documentation step.
 *
 * A status label carries a fact, not an instruction. These two builders turn
 * the fact into the turn the role needs: `testing-done` means "write the docs
 * on this branch", and `documented` means "review them, in the session that
 * already reviewed the code".
 *
 * They live in the relay because the prompt is the relay's to write; the
 * criteria live in the `review-documentation` skill and in
 * `persona-documenter`, so a wording change here cannot loosen a rule there.
 */
import { KIT, STATUS, parseMrStatus } from "../gitlab/labels.ts";

/**
 * The documenter's wake at `testing-done`.
 *
 * It is an in-MR run: the branch belongs to a merge request that is still
 * open, so the work lands on that branch and the same reviewer reads it.
 */
export function buildDocumentStepMessage(opts: {
  mrIid: number;
  labels: readonly string[];
}): string {
  return [
    `MR !${opts.mrIid} is tested (\`${STATUS.testingDone}\`).`,
    `Set \`${STATUS.documenting}\`, then follow persona-documenter: document this change on this branch, or skip.`,
    "Skip is the default. Write only when a page in this repository is now false, or a user-visible change needs a changelog line.",
    "Commit to the MR's own branch with a `Documented-by: bot-documenter` trailer; write nothing derivable from the code.",
    `Finish by setting \`${STATUS.documented}\` — with or without a commit. Do not merge this MR.`,
  ].join(" ");
}

/**
 * The reviewer's wake at `documented`.
 *
 * The same session, one turn later: it reviews the added documentation against
 * the behaviour it already read, not the code again.
 */
export function buildDocsReviewMessage(opts: { mrIid: number }): string {
  return [
    `MR !${opts.mrIid} is at \`${STATUS.documented}\`: the documentation step is done.`,
    "Invoke `review-documentation` and check only what changed since your code review: does the added documentation match the behaviour, is the changelog line right when one is needed, and is anything written that the code already says?",
    "Suggest documentation you think is missing; the documenter decides.",
    `Set \`${STATUS.deployApproved}\` when it holds, or \`${STATUS.changesRequested}\` with findings.`,
    "Do not re-review the code you already approved.",
  ].join(" ");
}

/**
 * The turn a state-driven wake gets, or null when the generic label message is
 * the right one.
 *
 * Keyed on the role *and* the status, because `documenter` and `reviewer` each
 * have a second, differently-shaped turn now.
 */
export function stateWakeMessage(
  role: string,
  labels: readonly string[],
  mrIid: number,
): string | null {
  const status = parseMrStatus([...labels]);
  if (role === "documenter" && status === STATUS.testingDone) {
    return buildDocumentStepMessage({ mrIid, labels });
  }
  if (role === "reviewer" && status === STATUS.documented) {
    return buildDocsReviewMessage({ mrIid });
  }
  return null;
}

/** Whether the MR is already documentation, so the step does not apply. */
export function isDocsOnlyMr(labels: readonly string[]): boolean {
  return labels.includes(KIT.docs);
}
