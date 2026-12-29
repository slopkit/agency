/**
 * The janitor's two open-work slots: one `kit::refactor` MR and one planned
 * `kit::spec` MR.
 *
 * The janitor surveys and then opens its work, so two runs can overlap — the
 * daily cron, a manual survey, a mention, or the relay's post-merge sweep. Left
 * alone, every one of them would open its own MR and the project would carry a
 * queue of refactors that nobody asked to review. The rule is therefore one
 * open MR per lane, decided from the open list itself rather than from what a
 * prompt remembers:
 *
 *   - a `kit::refactor` MR is the direct lane (only the janitor opens one);
 *   - a `kit::spec` MR opened by the janitor is the planned lane. Specs from the
 *     steward, the guardian, and the scaffolder are different work, so they do
 *     not fill this slot.
 *
 * The author is the primary answer; the branch prefix is the fallback for a
 * list response that omits the author, because `mr_open_draft` names the branch
 * `spec/janitor-<slug>`.
 */
import { identityForRole } from "../agents/identities.ts";
import type { Change } from "../forge/types.ts";
import { KIT } from "./labels.ts";

/** The janitor's GitLab user, read from the one identity catalog. */
export const JANITOR_USERNAME = identityForRole("janitor")!.username;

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

/** Whether this MR is the janitor's planned lane, not some other role's spec. */
export function isJanitorPlanMr(mr: JanitorLaneMr): boolean {
  if (!mr.labels.includes(KIT.spec)) return false;
  return mr.author?.username === JANITOR_USERNAME ||
    (mr.source_branch ?? "").startsWith("spec/janitor-");
}

/** The open refactor, or null when the direct lane is free. */
export function openRefactorMr(
  mrs: readonly JanitorLaneMr[],
): JanitorLaneMr | null {
  return mrs.find(isRefactorMr) ?? null;
}

/** The open janitor plan, or null when the planned lane is free. */
export function openJanitorPlanMr(
  mrs: readonly JanitorLaneMr[],
): JanitorLaneMr | null {
  return mrs.find(isJanitorPlanMr) ?? null;
}

/** The open MR filling `lane`, or null when that slot is free. */
export function openJanitorLaneMr(
  lane: JanitorLane,
  mrs: readonly JanitorLaneMr[],
): JanitorLaneMr | null {
  return lane === "refactor" ? openRefactorMr(mrs) : openJanitorPlanMr(mrs);
}
