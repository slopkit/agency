/**
 * Flue-free `revokeApproval` body.
 *
 * A human's approval is sticky by design: pushes do not clear it, because a fix
 * push is not a new decision. It is cleared only here, by an agent that decided
 * the change is no longer the one the human approved — and the note it must
 * leave is the reason the approval vanished, so the human can see why.
 */
import { HUMAN } from "../../gitlab/labels.ts";
import { assertAllowed } from "./acl.ts";
import { attachSessionFooter } from "./gitlab-actions.ts";
import type { StepRunner } from "../step.ts";
import type { ToolContext } from "../types.ts";

export type RevokeApprovalInput = {
  reason: string;
};

export type RevokeApprovalOutput = {
  revoked: boolean;
  reason: string;
};

export async function revokeApproval(
  ctx: ToolContext,
  data: RevokeApprovalInput,
  step: StepRunner,
): Promise<RevokeApprovalOutput> {
  assertAllowed(ctx, "mr.revokeApproval");
  const reason = data.reason.trim();
  if (!reason) {
    throw new Error(
      "mr_revoke_approval needs a reason: it is the only explanation the human gets",
    );
  }
  const mrIid = ctx.mrIid;
  if (!mrIid) throw new Error("No merge request iid in context");
  const mr = await ctx.gitlab.getMergeRequest(mrIid);
  if (!mr.labels.includes(HUMAN.approved)) {
    return { revoked: false, reason: "not_approved" };
  }
  await step.do("revoke", async () => {
    const next = mr.labels.filter((label) => label !== HUMAN.approved);
    await ctx.gitlab.updateMergeRequest(mrIid, {
      labels: next.join(","),
    });
    // Re-request review: without this the MR still shows a green approval
    // while the label says otherwise.
    await ctx.gitlab.unapproveMergeRequest(mrIid);
    await ctx.gitlab.createMrNote(
      mrIid,
      attachSessionFooter(
        `**SlopKit ${ctx.role}:** revoked the human approval.\n\n> ${reason}`,
        { role: ctx.role, projectId: ctx.projectId, mrIid },
      ),
    );
    return null;
  });
  return { revoked: true, reason };
}
