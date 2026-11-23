import { describe, expect, it } from "vitest";
import { STATUS } from "../gitlab/labels.ts";
import { transitionsForRole } from "../gitlab/status-machine.ts";
import { guardianMrBlurb } from "./guardian.ts";
import { janitorMrBlurb } from "./janitor.ts";

/**
 * A red pipeline now reaches these lanes in every waiting state, so their
 * standing instructions can no longer assume the state they were written for.
 * The first test asserts the fact the prose has to live with: each lane's only
 * edge to `status::changes-requested` runs from `status::deploy-approved`.
 */
function changesRequestedFrom(role: "guardian" | "janitor"): string[] {
  return transitionsForRole(role)
    .filter((transition) => transition.to === STATUS.changesRequested)
    .map((transition) => transition.from);
}

describe("MR instructions name only the status edges their lane has", () => {
  it("keeps the guardian's changes-requested advice at deploy-approved", () => {
    expect(changesRequestedFrom("guardian")).toEqual([STATUS.deployApproved]);
    const blurb = guardianMrBlurb();
    expect(blurb).toContain(STATUS.deployApproved);
    expect(blurb).toContain(STATUS.changesRequested);
    // What the guardian does in the other states the wake reaches it in.
    expect(blurb).toContain("mr_comment");
    expect(blurb).toContain("mr_ask_human");
    expect(blurb).not.toContain("push");
  });

  it("keeps the janitor's changes-requested advice at deploy-approved", () => {
    expect(changesRequestedFrom("janitor")).toEqual([STATUS.deployApproved]);
    const blurb = janitorMrBlurb();
    expect(blurb).toContain(STATUS.deployApproved);
    expect(blurb).toContain(STATUS.changesRequested);
    // Earlier states get the fix-and-push advice instead, which the lane can
    // follow: `ready` and `in-progress` have no changes-requested edge.
    expect(blurb).toContain("push the fix");
  });
});
