import { errorMessage } from "../errors.ts";
import type { KitRole } from "../roles.ts";
import {
  appendRoleTimeline,
  type TimelineRunSummary,
} from "./append-timeline.ts";
import { defaultRunGit } from "./repo.ts";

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

/**
 * Session env for the timeline writer.
 *
 * Rig resolves a layer's `contextEnv` once, when the session services start,
 * which is before the trigger's work context lands. So `CI_PROJECT_PATH` and
 * `CI_PROJECT_NAMESPACE` are present-but-empty in the agent-server process even
 * though the session context (`~/context.json`) carries both — and
 * `appendRoleTimeline` needs the group to find `kit-memory` at all, plus the
 * path for the entry it writes. The values have to come from the context, not
 * from `process.env`.
 */
export function timelineEnv(opts: {
  projectPath?: string;
  namespace?: string;
  projectRoot?: string;
  base?: NodeJS.ProcessEnv;
}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...(opts.base ?? process.env) };
  if (opts.projectPath) env.CI_PROJECT_PATH = opts.projectPath;
  if (opts.namespace) env.CI_PROJECT_NAMESPACE = opts.namespace;
  if (opts.projectRoot) env.CI_PROJECT_DIR = opts.projectRoot;
  return env;
}

/** HEAD of the session checkout, the sha the writer will record. */
async function headSha(env?: NodeJS.ProcessEnv): Promise<string> {
  const cwd = env?.CI_PROJECT_DIR || process.env.CI_PROJECT_DIR || process.cwd();
  const res = await defaultRunGit(["rev-parse", "HEAD"], cwd);
  return (res.stdout || "").trim();
}

export type RecordRunTimelineOptions = {
  role: KitRole;
  commitSha?: string;
  summary?: TimelineRunSummary;
  env?: NodeJS.ProcessEnv;
  /** Injection seam for tests; defaults to the real writer. */
  append?: typeof appendRoleTimeline;
  /** Injection seam for tests; defaults to `git rev-parse HEAD`. */
  resolveCommitSha?: () => Promise<string>;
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
  const { role, commitSha, env } = opts;
  if (SKIPPED_ROLES.has(role)) return false;

  // Sessions usually carry no commit sha, and one session serves every run for
  // its MR, so keying on the checkout's HEAD is what keeps the guard to "once
  // per commit" instead of "once per session".
  const sha = (commitSha || "").trim() ||
    (await (opts.resolveCommitSha ?? (() => headSha(env)))()) ||
    "unknown";
  const key = `${role}:${sha}`;
  if (recorded.has(key)) return false;
  recorded.add(key);

  const append = opts.append ?? appendRoleTimeline;
  try {
    // `jobSuccess: true` is accurate here: the finish seam only runs once the
    // response settles, so reaching it means the run completed.
    await append({
      role,
      summary: opts.summary ?? { jobSuccess: true },
      ...(env ? { env } : {}),
    });
    return true;
  } catch (err) {
    const log = opts.log ?? ((message: string) => console.warn(message));
    log(
      `memory timeline: ${key} not written: ${
        errorMessage(err)
      }`,
    );
    return false;
  }
}
