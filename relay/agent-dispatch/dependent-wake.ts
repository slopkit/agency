/**
 * The dependency wake seam shared by the merge and close paths.
 *
 * A trigger (a blocker merged, or closed without merging) scans the project's
 * open draft task merge requests for plans whose `blocked_by` header lists that
 * blocker. The merge path wakes only when every listed blocker is now merged,
 * while a close wakes for any dependent task so the planner can re-evaluate its
 * order while another blocker stays open.
 *
 * The wake is delivered directly, not through the shared dispatch closure: that
 * closure would prepend the trigger's subscription line and stamp the wake
 * `mrNotOpenAtWake` from the blocker's merged or closed state, while this wake
 * belongs to the dependent task and preflight must read the dependent's own
 * title, URL, labels, notes and commits. The scan is bounded and best-effort:
 * every failure is logged and skipped, and no failure escapes to change the
 * merge or close that triggered it.
 */
import { errorMessage } from "../../src/errors.ts";
import { KIT, STATUS } from "../../src/gitlab/labels.ts";
import type {
  AgentWork,
  DependencyCandidate,
  ListChangeFilesFn,
  ListDraftTasksFn,
  ReadFileAtRefFn,
  ReadMrFn,
} from "../../src/relay/types.ts";
import { parseBlockedBy } from "../../src/gitlab/blocked-by.ts";
import type { DispatchDeps } from "../dispatch.ts";
import type { DependencyScanSlice, DispatchSink } from "./types.ts";

/** The blocker event a dependency wake is for. */
export type DependencyWakeTrigger = {
  kind: "merged" | "closed";
  mrIid: number;
  /** The blocker's title when the event carried one. */
  mrTitle?: string;
};

/** Whether a listed blocker wakes its dependent task now. */
export type DependencyWakeGate = "all-blockers-merged" | "on-listed-blocker";

/** The injected readers the scan uses; tests pass fakes. */
export type DependencyWakeReaders = {
  listDraftTasks: ListDraftTasksFn;
  listChangeFiles: ListChangeFilesFn;
  readFileAtRef: ReadFileAtRefFn;
  readMr?: ReadMrFn;
};

/** Optional bounds for direct cases; production uses the defaults. */
export type DependencyWakeLimits = {
  maxCandidates?: number;
  maxReads?: number;
};

export type WakeDependentTasksInput = {
  projectId: string;
  projectPath?: string;
  token: string;
  trigger: DependencyWakeTrigger;
  gate: DependencyWakeGate;
  readers: DependencyWakeReaders;
  /** The raw delivery: never the dispatch closure's event enrichment. */
  deliver: DispatchSink;
  dispatchDeps: DispatchDeps;
  limits?: DependencyWakeLimits;
};

/** Candidates scanned per trigger before the skipped remainder is counted. */
export const DEPENDENCY_SCAN_MAX_CANDIDATES = 50;
/** Content reads (changed files, plan files, blocker states) per trigger. */
export const DEPENDENCY_SCAN_MAX_READS = 200;

/** `.slopkit/plans/tasks/<slug>/plan.md`, nothing outside the task root. */
const TASK_PLAN_PATH =
  /^\.slopkit\/plans\/tasks\/[A-Za-z0-9][A-Za-z0-9._-]*\/plan\.md$/;

export function isTaskPlanPath(path: string): boolean {
  if (!TASK_PLAN_PATH.test(path)) return false;
  return !path.split("/").some((part) => part === ".." || part === ".");
}

function blockerLabel(trigger: DependencyWakeTrigger): string {
  return trigger.mrTitle
    ? `!${trigger.mrIid} ("${trigger.mrTitle}")`
    : `!${trigger.mrIid}`;
}

function wakeMessage(trigger: DependencyWakeTrigger): string {
  if (trigger.kind === "merged") {
    return `Blocker ${blockerLabel(trigger)} merged and every listed blocker has merged; the task is unblocked. Continue its handoff.`;
  }
  return `Blocker ${blockerLabel(trigger)} closed without merging. The task's order may need re-evaluating: check the plan and its blocker list, and leave the task at \`status::draft\` while any listed blocker remains unmerged.`;
}

/**
 * Scan the project's waiting draft tasks and wake their planner for every
 * dependent the trigger and gate admit. Answers how many wakes were delivered.
 */
export async function wakeDependentTasks(
  input: WakeDependentTasksInput,
): Promise<number> {
  const { projectId, token, trigger, gate, readers } = input;
  const maxCandidates = input.limits?.maxCandidates ??
    DEPENDENCY_SCAN_MAX_CANDIDATES;
  const maxReads = input.limits?.maxReads ?? DEPENDENCY_SCAN_MAX_READS;

  let candidates: DependencyCandidate[];
  try {
    candidates = await readers.listDraftTasks({ projectId, token });
  } catch (error) {
    console.error(
      `relay: dependency scan failed project=${projectId} mr=!${trigger.mrIid} (${
        errorMessage(error)
      })`,
    );
    return 0;
  }

  const processed = candidates.slice(0, Math.max(0, maxCandidates));
  let skippedByCeiling = candidates.length - processed.length;
  let reads = 0;
  let woken = 0;
  const blockerStates = new Map<number, Promise<string | null>>();

  const skip = (candidateIid: number, reason: string): void => {
    console.log(
      `relay: dependency scan skip project=${projectId} mr=!${trigger.mrIid} ` +
        `candidate=!${candidateIid} reason=${reason}`,
    );
  };

  const readBlocker = async (
    mrIid: number,
  ): Promise<
    | { ok: true; state: string | null }
    | { ok: false; ceiling?: true; error?: unknown }
  > => {
    const cached = blockerStates.get(mrIid);
    if (cached) {
      try {
        return { ok: true, state: await cached };
      } catch (error) {
        return { ok: false, error };
      }
    }
    if (!readers.readMr) {
      return { ok: false, error: new Error("no merge request reader") };
    }
    if (reads >= maxReads) return { ok: false, ceiling: true };
    reads += 1;
    const readMr: ReadMrFn = readers.readMr;
    const pending = readMr({ projectId, mrIid, token })
      .then((mr) => mr?.state ?? null);
    blockerStates.set(mrIid, pending);
    try {
      return { ok: true, state: await pending };
    } catch (error) {
      return { ok: false, error };
    }
  };

  for (let index = 0; index < processed.length; index += 1) {
    const candidate = processed[index];
    if (
      candidate.iid === trigger.mrIid ||
      !candidate.labels.includes(KIT.task) ||
      !candidate.labels.includes(STATUS.draft)
    ) {
      continue;
    }
    if (reads + 2 > maxReads) {
      skippedByCeiling += processed.length - index;
      break;
    }

    reads += 1;
    let files: string[];
    try {
      files = await readers.listChangeFiles({
        projectId,
        mrIid: candidate.iid,
        token,
      });
    } catch (error) {
      skip(candidate.iid, `changed files unreadable (${errorMessage(error)})`);
      continue;
    }
    const planPaths = files.filter(isTaskPlanPath);
    if (planPaths.length !== 1) {
      skip(
        candidate.iid,
        planPaths.length === 0
          ? "no task plan file"
          : `${planPaths.length} task plan files`,
      );
      continue;
    }
    const ref = candidate.headSha ?? candidate.sourceBranch;
    if (!ref) {
      skip(candidate.iid, "no head ref for the task plan");
      continue;
    }
    reads += 1;
    let plan: string | null;
    try {
      plan = await readers.readFileAtRef({
        projectId,
        path: planPaths[0],
        ref,
        token,
      });
    } catch (error) {
      skip(candidate.iid, `plan unreadable (${errorMessage(error)})`);
      continue;
    }
    if (plan === null) {
      skip(candidate.iid, "task plan missing at head");
      continue;
    }
    const blocked = parseBlockedBy(plan);
    if (blocked.kind === "unparseable") {
      skip(candidate.iid, "blocked_by unparseable");
      continue;
    }
    if (blocked.kind === "none") continue;
    if (!blocked.mrIids.includes(trigger.mrIid)) continue;

    if (gate === "all-blockers-merged") {
      let allMerged = trigger.kind === "merged";
      let ceilingStopped = false;
      for (const blocker of blocked.mrIids) {
        if (blocker === trigger.mrIid) continue;
        const result = await readBlocker(blocker);
        if (!result.ok) {
          if (result.ceiling) {
            ceilingStopped = true;
          } else {
            skip(
              candidate.iid,
              `blocker !${blocker} unreadable (${errorMessage(result.error)})`,
            );
          }
          allMerged = false;
          break;
        }
        if (result.state !== "merged") {
          skip(
            candidate.iid,
            `blocker !${blocker} is not merged (${result.state ?? "unknown"})`,
          );
          allMerged = false;
          break;
        }
      }
      if (ceilingStopped) {
        skippedByCeiling += processed.length - index;
        break;
      }
      if (!allMerged) continue;
    }

    const work: AgentWork = {
      projectId,
      ...(input.projectPath ? { projectPath: input.projectPath } : {}),
      mrIid: candidate.iid,
      mrId: candidate.id,
      role: "planner",
      mode: "agent",
      reason: trigger.kind === "merged"
        ? "dependency_merged"
        : "dependency_closed",
      dependencyWake: { kind: trigger.kind, blockerIid: trigger.mrIid },
      message: wakeMessage(trigger),
    };
    try {
      await input.deliver(work, input.dispatchDeps);
      woken += 1;
    } catch (error) {
      console.error(
        `relay: dependency wake failed project=${projectId} ` +
          `mr=!${trigger.mrIid} candidate=!${candidate.iid} (${
            errorMessage(error)
          })`,
      );
    }
  }

  if (skippedByCeiling > 0) {
    console.log(
      `relay: dependency scan ceiling project=${projectId} mr=!${trigger.mrIid} ` +
        `skipped=${skippedByCeiling}`,
    );
  }
  return woken;
}

/** The change-event slice a dependency scan reads, plus its raw delivery. */
export type DependencyWakeCall = DependencyScanSlice & {
  projectId: string;
  projectPath?: string;
  apiToken: string;
  dispatchDeps: DispatchDeps;
  deliver: DispatchSink;
};

/**
 * Run the dependency scan for one change event: build the readers when the
 * wiring supplied them, wake with the trigger and gate, and own the error
 * boundary. Answers the wakes delivered; 0 when no readers were wired or the
 * scan threw — a bug in the seam never changes the event that triggered it.
 */
export async function wakeDependents(
  call: DependencyWakeCall,
  trigger: DependencyWakeTrigger,
  gate: DependencyWakeGate,
): Promise<number> {
  const { listDraftTasks, listChangeFiles, readFileAtRef } = call;
  if (!listDraftTasks || !listChangeFiles || !readFileAtRef) return 0;
  const readers: DependencyWakeReaders = {
    listDraftTasks,
    listChangeFiles,
    readFileAtRef,
    ...(call.readMr ? { readMr: call.readMr } : {}),
  };
  try {
    return await wakeDependentTasks({
      projectId: call.projectId,
      ...(call.projectPath ? { projectPath: call.projectPath } : {}),
      token: call.apiToken,
      trigger,
      gate,
      readers,
      deliver: call.deliver,
      dispatchDeps: call.dispatchDeps,
    });
  } catch (error) {
    console.error(
      `relay: dependency scan failed project=${call.projectId} ` +
        `mr=!${trigger.mrIid} (${errorMessage(error)})`,
    );
    return 0;
  }
}
