/**
 * The Reviewer's and Tester's verdicts as commit checks, `agency/review` and
 * `agency/test`, so a repo can require them before a merge like any other
 * check. They follow the status a role sets: the label stays the record of
 * progress, the check is what the forge's merge gate reads.
 */
import { STATUS } from "../gitlab/labels.ts";
import type { CommitCheck } from "./types.ts";

export const REVIEW_CHECK = "agency/review";
export const TEST_CHECK = "agency/test";

type Verdict = Omit<CommitCheck, "sha" | "url">;

/** The check a status change publishes, or null when it publishes none. */
export function verdictCheck(role: string, from: string, to: string): Verdict | null {
  if (to === STATUS.readyForReview) {
    return { name: REVIEW_CHECK, state: "pending", description: "Waiting for the reviewer" };
  }
  if (role === "reviewer") {
    if (to === STATUS.approved || to === STATUS.deployApproved) {
      return { name: REVIEW_CHECK, state: "success", description: "The reviewer approved" };
    }
    if (to === STATUS.changesRequested) {
      return { name: REVIEW_CHECK, state: "failure", description: "The reviewer requested changes" };
    }
  }
  if (role === "tester") {
    if (to === STATUS.testing) {
      return { name: TEST_CHECK, state: "pending", description: "The tester is testing" };
    }
    if (to === STATUS.testingDone || to === STATUS.deployApproved) {
      return { name: TEST_CHECK, state: "success", description: "The tester signed off" };
    }
    if (to === STATUS.changesRequested && from === STATUS.testing) {
      return { name: TEST_CHECK, state: "failure", description: "The tester found a problem" };
    }
  }
  return null;
}
