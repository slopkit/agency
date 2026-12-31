/**
 * The merge event's handler: a recorded merge clears its live-work labels
 * (best-effort, above the runtime guard) and closes a merged task's lane
 * issue, then wakes the split or epic-split scaffolder or wipes the sessions —
 * a docs merge wipes only. No merge starts the janitor: a merged refactor is
 * wiped like any other, and the next clean-up is the next day's.
 */
import { errorMessage } from "../../src/errors.ts";
import type { ChangeEvent } from "../../src/forge/events.ts";
import { KIT } from "../../src/gitlab/labels.ts";
import { clearLiveWorkLabelsAfterMerge } from "../../src/gitlab/merged-labels.ts";
import { issueOfLaneBranch } from "../../src/relay/forge-lane.ts";
import { buildSplitModeMessage } from "../../src/relay/split-message.ts";
import { defaultReadMr, defaultWriteMrLabels } from "../env-deps.ts";
import type { AgentHandleResult } from "../webhook.ts";
import {
  wakeDependentTasks,
  type DependencyWakeReaders,
} from "./dependent-wake.ts";
import { logChangeEntry, missingRuntime, type RunWork } from "./shared.ts";
import type { ReadMrFn, WriteMrLabelsFn } from "../../src/relay/types.ts";
import type { DispatchSink, MergeDispatchSlice } from "./types.ts";
import { wipeWork } from "./wipe.ts";

export type MergeHandlerInput = MergeDispatchSlice & {
  run: RunWork;
  /** Raw delivery for dependency wakes; bypasses the event's closure. */
  deliver: DispatchSink;
};

export async function handleMergeEvent(
  event: ChangeEvent,
  ctx: MergeHandlerInput,
): Promise<AgentHandleResult> {
  const { change } = event;
  const mrIid = change.number;
  const mrId = change.id;
  const labels = change.labels;
  logChangeEntry(ctx, event.action, mrIid, labels);

  // Above the runtime guard: the label is a record about a merge that already
  // happened, and a relay with no Rig still owes GitLab that record. The write
  // is best-effort — a failed label must never turn a delivered merge into an
  // error response, and it must not delay or skip the split/documenter wake.
  //
  // The write produces a second `label_update` webhook. Today that resolves no
  // state role (the MR is merged), so it dispatches nobody; if `merge` ever
  // consults `hasKitOrStatusLabelChange`, this becomes a loop.
  // A close is not a merge, so it keeps its status label.
  const terminalMerge = change.state === "merged" || change.mergedAt != null;
  if (ctx.apiToken) {
    if (terminalMerge) {
      await clearMergedMrLabels(ctx, mrIid);
    }
  }
  // A task's lane issue is done when the task merges. Its description is the
  // plan by then, so no closing keyword is left for the forge to see.
  // A spec stays open for the tasks its split creates.
  const laneIssue = issueOfLaneBranch(change.sourceBranch);
  if (laneIssue && labels.includes(KIT.task) && ctx.closeIssueLane) {
    try {
      const closed = await ctx.closeIssueLane({
        projectId: ctx.projectId,
        issueNumber: laneIssue,
        changeNumber: mrIid,
      });
      console.log(
        `relay: mr merge → lane issue #${laneIssue} ${closed} project=${ctx.projectId} mr=!${mrIid}`,
      );
    } catch (error) {
      console.error(
        `relay: lane issue #${laneIssue} not closed project=${ctx.projectId} ` +
          `mr=!${mrIid} (${errorMessage(error)})`,
      );
    }
  }
  if (!ctx.dispatchDeps) return missingRuntime();
  let n = 0;
  const title = change.title;
  const env = ctx.env ?? process.env;
  const defaultBranch = event.repo?.defaultBranch ||
    env.KIT_TRIGGER_REF ||
    process.env.KIT_TRIGGER_REF ||
    "main";
  if (labels.includes(KIT.spec)) {
    console.log(
      `relay: mr merge → scaffolder split project=${ctx.projectId} mr=!${mrIid}`,
    );
    await ctx.run({
      projectId: ctx.projectId,
      mrIid,
      mrId,
      role: "scaffolder",
      mode: "split",
      message: buildSplitModeMessage({
        mode: "split",
        mrIid,
        title,
        defaultBranch,
      }),
      reason: "mr_merged_spec",
    });
    n += 1;
  } else if (labels.includes(KIT.epic)) {
    console.log(
      `relay: mr merge → scaffolder epic-split project=${ctx.projectId} mr=!${mrIid}`,
    );
    await ctx.run({
      projectId: ctx.projectId,
      mrIid,
      mrId,
      role: "scaffolder",
      mode: "epic-split",
      message: buildSplitModeMessage({
        mode: "epic-split",
        mrIid,
        title,
        defaultBranch,
      }),
      reason: "mr_merged_epic",
    });
    n += 1;
  } else if (labels.includes(KIT.docs)) {
    await ctx.run(wipeWork({
      projectId: ctx.projectId,
      mrIid,
      mrId,
      reason: "mr_merged",
    }));
    n += 1;
    console.log(
      `relay: mr merge wipe-only ${KIT.docs} project=${ctx.projectId} mr=!${mrIid}`,
    );
  } else {
    // Nothing runs after a merge now. The documentation step happened on
    // the branch, before this merge, so the only work left is clearing the
    // MR's sessions.
    await ctx.run(wipeWork({
      projectId: ctx.projectId,
      mrIid,
      mrId,
      reason: "mr_merged",
    }));
    n += 1;
  }
  if (terminalMerge) {
    const readers = mergeReaders(ctx);
    if (readers) {
      try {
        n += await wakeDependentTasks({
          projectId: ctx.projectId,
          ...(ctx.projectPath ? { projectPath: ctx.projectPath } : {}),
          token: ctx.apiToken,
          trigger: {
            kind: "merged",
            mrIid,
            ...(title ? { mrTitle: title } : {}),
          },
          gate: "all-blockers-merged",
          readers,
          deliver: ctx.deliver,
          dispatchDeps: ctx.dispatchDeps,
        });
      } catch (error) {
        // The seam logs and swallows its own failures; this boundary keeps a
        // bug in it from changing the merge's result or dispatched count.
        console.error(
          `relay: dependency scan failed project=${ctx.projectId} ` +
            `mr=!${mrIid} (${errorMessage(error)})`,
        );
      }
    }
  }
  return { dispatched: n };
}

function mergeReaders(ctx: MergeHandlerInput): DependencyWakeReaders | null {
  const { listDraftTasks, listChangeFiles, readFileAtRef } = ctx;
  if (!listDraftTasks || !listChangeFiles || !readFileAtRef) return null;
  return {
    listDraftTasks,
    listChangeFiles,
    readFileAtRef,
    ...(ctx.readMr ? { readMr: ctx.readMr } : {}),
  };
}

/**
 * Clear every live-work label from an MR whose merge this event announced:
 * `status::*` and an open `human::question`.
 *
 * The GitLab console merge is the other door into the same state the `mr_merge`
 * tool leaves behind, so it gets the same record: a merged MR carries no status
 * and no open question. The rule itself lives in
 * `clearLiveWorkLabelsAfterMerge` (`src/gitlab/merged-labels.ts`); what stays
 * here is this door's transport and its one difference from the tool — no
 * fallback list, because `attrs.labels` is a pre-merge snapshot and writing it
 * back could resurrect a label the merge path already changed.
 *
 * It strips only a merge, never a close: `attrs` says which action fired, and a
 * closed MR's status is still the state someone needs to read. When the webhook
 * omits `state`, a non-null `merged_at` is the same fact.
 *
 * Best-effort by design: a label about a merge that already happened must never
 * fail the delivery or delay the split/documenter wake. A failed read with no
 * fallback leaves the status in place, and the nightly report names the record.
 * The write produces a second `label_update` webhook on a merged MR, which
 * resolves no state role today and dispatches nobody.
 */
async function clearMergedMrLabels(
  ctx: {
    projectId: string;
    apiToken: string;
    readMr?: ReadMrFn;
    writeMrLabels?: WriteMrLabelsFn;
  },
  mrIid: number,
): Promise<void> {
  const readMr = ctx.readMr ?? defaultReadMr;
  const writeMrLabels = ctx.writeMrLabels ?? defaultWriteMrLabels;
  const clear = await clearLiveWorkLabelsAfterMerge({
    read: async () =>
      (await readMr({
        projectId: ctx.projectId,
        mrIid,
        token: ctx.apiToken,
      }))?.labels ?? null,
    write: async (labels) => {
      await writeMrLabels({
        projectId: ctx.projectId,
        mrIid,
        labels,
        token: ctx.apiToken,
      });
    },
  });
  const failed = clear.readError ?? clear.writeError;
  if (failed !== undefined) {
    console.error(
      `relay: merge live-work labels not cleared ` +
        `project=${ctx.projectId} mr=!${mrIid} (${errorMessage(failed)})`,
    );
  }
}
