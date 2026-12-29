/**
 * The merge event's handler: a recorded merge clears its live-work labels
 * (best-effort, above the runtime guard) and closes a merged task's lane
 * issue, then wakes the split or epic-split scaffolder or wipes the sessions —
 * a docs merge wipes only. A merged refactor then asks the janitor for the
 * next refactor, once per merged merge request in this process.
 */
import { errorMessage } from "../../src/errors.ts";
import type { ChangeEvent } from "../../src/forge/events.ts";
import { KIT } from "../../src/gitlab/labels.ts";
import { clearLiveWorkLabelsAfterMerge } from "../../src/gitlab/merged-labels.ts";
import type { DailySessionClient } from "../../src/runtime/daily-session.ts";
import { issueOfLaneBranch } from "../../src/relay/forge-lane.ts";
import { dispatchJanitorSweep } from "../../src/relay/janitor-sweep.ts";
import { buildSplitModeMessage } from "../../src/relay/split-message.ts";
import type { RuntimeApi } from "../dispatch.ts";
import {
  defaultReadMr,
  defaultReadOpenJanitorMrs,
  defaultWriteMrLabels,
} from "../env-deps.ts";
import type { AgentHandleResult } from "../webhook.ts";
import { logChangeEntry, missingRuntime, type RunWork } from "./shared.ts";
import type {
  ReadMrFn,
  ReadOpenJanitorMrsFn,
  WriteMrLabelsFn,
} from "../../src/relay/types.ts";
import type { MergeDispatchSlice } from "./types.ts";
import { wipeWork } from "./wipe.ts";

export type MergeHandlerInput = MergeDispatchSlice & { run: RunWork };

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
  if (ctx.apiToken) {
    // A close is not a merge, so it keeps its status label.
    const terminalMerge = change.state === "merged" || change.mergedAt != null;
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
  const dispatchDeps = ctx.dispatchDeps;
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
  // A merged refactor empties the janitor's direct lane, so ask for the
  // next one now instead of at the next cron. The helper refuses while a
  // refactor or a janitor plan is already open, and leaves the schedule to
  // cover that case.
  n += await maybeSweepJanitorAfterRefactorMerge({
    labels,
    projectId: ctx.projectId,
    projectPath: ctx.projectPath,
    mrIid,
    gitlabUrl: ctx.gitlabUrl,
    defaultBranch,
    apiToken: ctx.apiToken,
    client: dispatchDeps.client,
    readOpenJanitorMrs: ctx.readOpenJanitorMrs,
    env,
  });
  return { dispatched: n };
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

/**
 * One merged MR starts at most one post-merge sweep in this process.
 *
 * GitLab can retry a webhook, and the sweep opens no MR before the session has
 * read the tree, so an open-list check alone cannot tell a retry from the first
 * delivery. The key is the merged MR, which is what the sweep is for: a second
 * refactor merge is a different key and still gets its own sweep.
 */
const janitorSweepsDispatched = new Set<string>();

/** Test helper: forget which merges already started a sweep. */
export function resetJanitorSweeps(): void {
  janitorSweepsDispatched.clear();
}

/**
 * Ask for the next refactor when this merge emptied the janitor's direct lane.
 *
 * Best-effort by design: the merge is already recorded and the documenter wake
 * already went out, so a refused GitLab read, a missing janitor PAT, or an
 * unready runtime is one log line — never a failed delivery for a merge that
 * happened.
 */
async function maybeSweepJanitorAfterRefactorMerge(opts: {
  labels: readonly string[];
  projectId: string;
  projectPath?: string;
  mrIid: number;
  gitlabUrl: string;
  defaultBranch: string;
  apiToken: string;
  client: RuntimeApi;
  readOpenJanitorMrs?: ReadOpenJanitorMrsFn;
  env: NodeJS.ProcessEnv;
}): Promise<number> {
  if (!opts.labels.includes(KIT.refactor)) return 0;
  const key = `${opts.projectId}:${opts.mrIid}`;
  if (janitorSweepsDispatched.has(key)) {
    console.log(
      `relay: janitor sweep skipped project=${opts.projectId} mr=!${opts.mrIid} ` +
        `reason=already_ran`,
    );
    return 0;
  }
  const projectPath = (opts.projectPath || "").trim();
  if (!projectPath) {
    console.log(
      `relay: janitor sweep skipped project=${opts.projectId} mr=!${opts.mrIid} ` +
        `reason=no_project_path`,
    );
    return 0;
  }
  if (!opts.apiToken) {
    console.log(
      `relay: janitor sweep skipped project=${opts.projectId} mr=!${opts.mrIid} ` +
        `reason=no_gitlab_token`,
    );
    return 0;
  }
  const repoUrl = (opts.env.KIT_JANITOR_REPO_URL || "").trim() ||
    `${opts.gitlabUrl.replace(/\/$/, "")}/${projectPath}.git`;
  try {
    const readOpenJanitorMrs = opts.readOpenJanitorMrs ??
      defaultReadOpenJanitorMrs;
    const openMrs = await readOpenJanitorMrs({
      projectId: opts.projectId,
      token: opts.apiToken,
    });
    const outcome = await dispatchJanitorSweep({
      projectId: opts.projectId,
      projectPath,
      repoUrl,
      defaultBranch: opts.defaultBranch,
      mrIid: opts.mrIid,
      mergedLabels: opts.labels,
      openMrs,
      client: opts.client as unknown as DailySessionClient,
      env: opts.env,
    });
    if (!outcome.ran) {
      console.log(
        `relay: janitor sweep skipped project=${opts.projectId} mr=!${opts.mrIid} ` +
          `reason=${outcome.reason}`,
      );
      return 0;
    }
    janitorSweepsDispatched.add(key);
    console.log(
      `relay: janitor sweep ${outcome.action} project=${opts.projectId} ` +
        `mr=!${opts.mrIid} session=${outcome.session}`,
    );
    return 1;
  } catch (error) {
    console.error(
      `relay: janitor sweep failed project=${opts.projectId} mr=!${opts.mrIid}: ${
        errorMessage(error)
      }`,
    );
    return 0;
  }
}
