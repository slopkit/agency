/**
 * The janitor's limits: one MR a day, and one open MR per lane.
 *
 * The janitor surveys and then opens its work, so runs can overlap or repeat —
 * the daily job, its CI retry, a manual survey, a mention. Left alone, every
 * one of them would open its own MR and the project would carry a queue of
 * refactors that nobody asked to review. Both limits are therefore decided from
 * the MRs themselves rather than from what a prompt remembers.
 *
 * A clean-up run opens one MR, direct or planned, and a project gets one
 * clean-up a day: `janitorMrSince` finds the janitor's MR of the day in any
 * state, so one that already merged still ends the day.
 *
 * The lanes hold one open MR each:
 *
 *   - a `kit::refactor` MR is the direct lane (only the janitor opens one);
 *   - a `kit::spec` MR opened by the janitor is the planned lane. Specs from the
 *     steward, the guardian, and the scaffolder are different work, so they do
 *     not fill this slot.
 *
 * The author is the primary answer; the branch prefix is the fallback for a
 * list response that omits the author, or a project where every role posts as
 * one account, because `mr_open_draft` names the branch `spec/janitor-<slug>`.
 *
 * Neither limit reads the epics and tasks a merged plan splits into: other
 * roles open and finish those.
 */
import { identityForRole } from "../agents/identities.ts";
import type { Change, Forge } from "../forge/types.ts";
import { KIT } from "./labels.ts";

/** The janitor's GitLab user, read from the one identity catalog. */
export const JANITOR_USERNAME = identityForRole("janitor")!.username;

const PLAN_BRANCH_PREFIX = "spec/janitor-";

/** The part of a GitLab MR the lane rules read. */
export type JanitorLaneMr = {
  iid: number;
  labels: readonly string[];
  author?: { username?: string };
  source_branch?: string;
};

/** The lane's view of an open change read through the forge port. */
export function toJanitorLaneMr(change: Change): JanitorLaneMr {
  return {
    iid: change.number,
    labels: change.labels,
    ...(change.author ? { author: change.author } : {}),
    source_branch: change.sourceBranch,
  };
}

/** The janitor's two lanes, as `mr_open_draft` names the kinds. */
export type JanitorLane = "refactor" | "plan";

/** Whether this MR is the janitor's direct lane. */
export function isRefactorMr(mr: JanitorLaneMr): boolean {
  return mr.labels.includes(KIT.refactor);
}

/** The branch of a janitor plan; `mr_open_draft` adds a prefix the slug lacks. */
export function janitorPlanBranch(slug: string): string {
  return `${PLAN_BRANCH_PREFIX}${slug.replace(/^janitor-/, "")}`;
}

/** Whether the janitor opened this MR, as far as its author or branch says. */
function openedByJanitor(mr: JanitorLaneMr): boolean {
  return mr.author?.username === JANITOR_USERNAME ||
    (mr.source_branch ?? "").startsWith(PLAN_BRANCH_PREFIX);
}

/** Whether this MR is the janitor's planned lane, not some other role's spec. */
export function isJanitorPlanMr(mr: JanitorLaneMr): boolean {
  return mr.labels.includes(KIT.spec) && openedByJanitor(mr);
}

/**
 * Whether this MR is the janitor's, in either lane. A plan is not asked for its
 * kind: the scaffolder may since have retyped a small one to `kit::task`.
 */
export function isJanitorMr(mr: JanitorLaneMr): boolean {
  return isRefactorMr(mr) || openedByJanitor(mr);
}

/** The open MR filling `lane`, or null when that slot is free. */
export function openJanitorLaneMr(
  lane: JanitorLane,
  mrs: readonly JanitorLaneMr[],
): JanitorLaneMr | null {
  return mrs.find(lane === "refactor" ? isRefactorMr : isJanitorPlanMr) ?? null;
}

/**
 * The MR the janitor opened on `day` (`YYYY-MM-DD`, UTC) or later, in any
 * state, or null when it has opened none.
 */
export async function janitorMrSince(
  forge: Pick<Forge, "listChangesCreatedSince">,
  day: string,
): Promise<JanitorLaneMr | null> {
  const opened = await forge.listChangesCreatedSince(`${day}T00:00:00Z`);
  return opened.map(toJanitorLaneMr).find(isJanitorMr) ?? null;
}
