import type { KitRole } from "../roles.ts";
import {
  appendRoleTimeline,
  type TimelineRunSummary,
} from "./append-timeline.ts";

/**
 * Roles that must not write a timeline yet. The steward's wiki push rights
 * land with `slopkit/agency!12` item 5; until then it would only log a failed
 * push on every run.
 */
const SKIPPED_ROLES: ReadonlySet<KitRole> = new Set(["steward"]);

/**
 * The finish seam fires at every would-stop, and a retried submission re-runs
 * the callbacks, so one run would otherwise append several entries for the
 * same commit. Module scope is the right lifetime: the agent module is one
 * process per session.
 *
 * A key is claimed before the write is attempted, so the guard is
 * at-most-once: a finish that arrives after a failed push does not retry it.
 * A retry could duplicate an entry when the push landed but the process died
 * before the call returned.
 */
const recorded = new Set<string>();

/** Drop the once-per-run guard (tests). */
export function resetRunTimeline(): void {
  recorded.clear();
}

export type RecordRunTimelineOptions = {
  role: KitRole;
  commitSha?: string;
  summary?: TimelineRunSummary;
  env?: NodeJS.ProcessEnv;
  /** Injection seam for tests; defaults to the real writer. */
  append?: typeof appendRoleTimeline;
  /** Injection seam for tests; defaults to console.warn. */
  log?: (message: string) => void;
};

/**
 * Append one `roles/<role>/timeline.md` entry per role and commit. Best
 * effort by design: this runs at the agent finish seam, where a throw fails
 * the submission, so a wiki problem is logged and swallowed instead.
 */
export async function recordRunTimeline(
  opts: RecordRunTimelineOptions,
): Promise<boolean> {
  const { role, commitSha } = opts;
  if (SKIPPED_ROLES.has(role)) return false;

  const key = `${role}:${commitSha || "unknown"}`;
  if (recorded.has(key)) return false;
  recorded.add(key);

  const append = opts.append ?? appendRoleTimeline;
  try {
    // `jobSuccess: true` is accurate here: the finish seam only runs once the
    // response settles, so reaching it means the run completed.
    await append({
      role,
      summary: opts.summary ?? { jobSuccess: true },
      ...(opts.env ? { env: opts.env } : {}),
    });
    return true;
  } catch (err) {
    const log = opts.log ?? ((message: string) => console.warn(message));
    log(
      `memory timeline: ${key} not written: ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return false;
  }
}
