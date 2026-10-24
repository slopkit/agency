import { appendFile } from "node:fs/promises";
import { join } from "node:path";
import type { KitRole } from "../roles.ts";
import { memoryConfigFromEnv } from "./gitlab-api.ts";
import {
  commitAndPush,
  ensureMemoryRepo,
  type RunGit,
  defaultRunGit,
} from "./repo.ts";
import { formatTimelineEntry } from "./timeline.ts";

export type TimelineRunSummary = {
  jobSuccess: boolean;
  statusChange?: string;
  pushedCommits?: number;
};

function utcDate(d = new Date()): string {
  return d.toISOString().slice(0, 10);
}

async function gitLogSubject(
  cwd: string,
  runGit: RunGit,
): Promise<{ sha: string; subject: string }> {
  const sha = await runGit(["rev-parse", "HEAD"], cwd);
  const subject = await runGit(["log", "-1", "--format=%s"], cwd);
  return {
    sha: (sha.stdout || "").trim() || "unknown",
    subject: (subject.stdout || "").trim() || "(no subject)",
  };
}

function whatLine(summary: TimelineRunSummary): string {
  const parts: string[] = [];
  if (summary.statusChange) parts.push(summary.statusChange);
  if (typeof summary.pushedCommits === "number") {
    parts.push(
      summary.pushedCommits > 0
        ? `pushed ${summary.pushedCommits} commits`
        : "no code push",
    );
  }
  parts.push(summary.jobSuccess ? "job success" : "job failed");
  return parts.join("; ");
}

export async function appendRoleTimeline(opts: {
  role: KitRole;
  summary: TimelineRunSummary;
  env?: NodeJS.ProcessEnv;
  runGit?: RunGit;
  fetchFn?: typeof fetch;
}): Promise<void> {
  const env = opts.env ?? process.env;
  const cfg = memoryConfigFromEnv(env);
  if (!cfg) {
    console.warn("memory timeline: skipped (no token/group)");
    return;
  }

  const runGit = opts.runGit ?? defaultRunGit;
  const projectRoot = env.CI_PROJECT_DIR || process.cwd();
  const repo = await ensureMemoryRepo({
    cfg,
    role: opts.role,
    projectRoot,
    fetchFn: opts.fetchFn,
    runGit,
  });

  const { sha, subject } = await gitLogSubject(projectRoot, runGit);
  const mrIid = Number(env.CI_MERGE_REQUEST_IID || "0");
  const projectPath = env.CI_PROJECT_PATH || "unknown";
  const projectUrl = (env.CI_PROJECT_URL || "").replace(/\/$/, "");
  const mrUrl = projectUrl && mrIid
    ? `${projectUrl}/-/merge_requests/${mrIid}`
    : "";

  const entry = formatTimelineEntry({
    date: utcDate(),
    repo: projectPath,
    mrIid,
    mrUrl,
    commitSha: sha,
    commitSubject: subject,
    what: whatLine(opts.summary),
  });

  const timelinePath = join(repo.dir, `roles/${opts.role}/timeline.md`);
  await appendFile(timelinePath, `${entry}\n`, "utf8");
  await commitAndPush({
    repo,
    message: `chore(memory): timeline ${opts.role} ${sha.slice(0, 7)}`,
    // Timeline entries belong to a role, so the commit is authored by it.
    role: opts.role,
    runGit,
  });
}
