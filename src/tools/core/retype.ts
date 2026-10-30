/**
 * Flue-free `retypeMr` body.
 *
 * A spec and a task are the same artifact at different sizes: a spec will be
 * split into plans, a task *is* the plan. Retyping moves an MR between them in
 * place — same branch, same history — instead of closing one and opening
 * another, which is how a "small" change ends up as two MRs and a merge gate it
 * never needed.
 *
 * Downgrade (scaffolder, spec → task): a spec that turned out trivial stops
 * before the merge-and-split and becomes the implementation MR. Status stays
 * `draft`, so the planner still plans it.
 *
 * Escalate (planner/developer, task → spec): a task that turned out bigger than
 * its description goes back to the scaffolder to size and split.
 */
import { HUMAN, KIT, STATUS, parseMrStatus } from "../../gitlab/labels.ts";
import { undraftTitle } from "../../gitlab/client.ts";
import { assertAllowed } from "./acl.ts";
import type { StepRunner } from "../step.ts";
import type { ToolContext } from "../types.ts";

export type RetypeInput = {
  kind: "spec" | "task";
  title?: string;
  description?: string;
};

export type RetypeOutput = {
  retyped: boolean;
  reason: string;
  kind: "spec" | "task";
  labels: string[];
};

const KIND_LABELS: string[] = [KIT.spec, KIT.epic, KIT.task];

export async function retypeMr(
  ctx: ToolContext,
  data: RetypeInput,
  step: StepRunner,
): Promise<RetypeOutput> {
  assertAllowed(ctx, "mr.retype");
  const mrIid = ctx.mrIid;
  if (!mrIid) throw new Error("No merge request iid in context");
  const mr = await ctx.gitlab.getMergeRequest(mrIid);
  const status = parseMrStatus(mr.labels);
  if (!status) {
    throw new Error("MR has no recognizable status::* label");
  }
  const target = data.kind === "spec" ? KIT.spec : KIT.task;
  if (mr.labels.includes(target)) {
    return {
      retyped: false,
      reason: "already_that_kind",
      kind: data.kind,
      labels: mr.labels,
    };
  }
  // An approval belongs to the artifact the human read. Retyping changes what
  // the MR is, so the approval no longer applies to it.
  if (mr.labels.includes(HUMAN.approved)) {
    throw new Error(
      "MR is human-approved; revoke the approval (mr_revoke_approval) before retyping it",
    );
  }
  const escalation = data.kind === "spec";
  if (!escalation && status !== STATUS.draft) {
    throw new Error(
      `only a draft spec can become a task; this MR is ${status}`,
    );
  }

  const nextStatus = escalation ? STATUS.draft : status;
  const nextLabels = mr.labels
    .filter((label) => !KIND_LABELS.includes(label))
    .filter((label) => !label.startsWith("status::"))
    .concat([target, nextStatus]);
  const stripped = undraftTitle(mr.title);
  const title = data.title?.trim() || stripped;

  await step.do("retype", async () => {
    // Labels first, then draft/title: the combined PUT leaves `Draft:` titles
    // in place. The second write carries no kit/status delta, so it cannot
    // trigger a second dispatch.
    await ctx.gitlab.updateMergeRequest(mrIid, {
      labels: nextLabels.join(","),
    });
    await ctx.gitlab.updateMergeRequest(mrIid, {
      draft: true,
      title: `Draft: ${title}`,
      ...(data.description !== undefined
        ? { description: data.description }
        : {}),
    });
    return null;
  });

  return {
    retyped: true,
    reason: escalation ? "escalated" : "downgraded",
    kind: data.kind,
    labels: nextLabels,
  };
}
