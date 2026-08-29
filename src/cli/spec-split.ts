#!/usr/bin/env node
/**
 * Post-merge on default branch: if this commit merged a kit::spec MR, run the
 * scaffolder in split mode (plans + draft epic/task MRs).
 *
 * Env: GITLAB_TOKEN, CI_PROJECT_ID, CI_COMMIT_SHA, CI_DEFAULT_BRANCH,
 *      KIT_AGENCY_ROOT, FLUE_* / DATABASE_URL
 */
import { access } from "node:fs/promises";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { createGitLabClient } from "../gitlab/client.ts";
import { KIT, STATUS } from "../gitlab/labels.ts";

async function main() {
  const token = process.env.GITLAB_TOKEN ||
    process.env.GITLAB_GROUP_ACCESS_TOKEN || "";
  const projectId = process.env.CI_PROJECT_ID || "";
  const sha = process.env.CI_COMMIT_SHA || "";
  const apiUrl = process.env.CI_API_V4_URL ||
    `https://${process.env.GITLAB_HOST || "gitlab.techtailors.net"}/api/v4`;
  const agencyRoot = process.env.KIT_AGENCY_ROOT;
  if (!token || !projectId || !sha) {
    throw new Error("GITLAB_TOKEN, CI_PROJECT_ID, CI_COMMIT_SHA required");
  }
  if (!agencyRoot) throw new Error("KIT_AGENCY_ROOT required");

  const gitlab = createGitLabClient({ apiUrl, projectId, token });
  const mr = await gitlab.findMergedMrByCommit(sha);
  if (!mr) {
    console.log("spec-split: no merged MR for this commit — skip");
    process.exit(0);
  }
  const labels = mr.labels ?? [];
  if (!labels.includes(KIT.spec)) {
    console.log(
      `spec-split: merged !${mr.iid} is not kit::spec (${labels.join(",")}) — skip`,
    );
    process.exit(0);
  }

  const root = process.env.CI_PROJECT_DIR || process.cwd();
  const marker = join(root, ".slopkit", "plans", `.kit-split-mr-${mr.iid}`);
  try {
    await access(marker);
    console.log(
      `spec-split: marker exists for !${mr.iid} (${marker}) — already split`,
    );
    process.exit(0);
  } catch {
    // not split yet
  }

  // Prefer ready; still split if only kit::spec (human may have merged from draft)
  const ready = labels.includes(STATUS.ready);
  console.log(
    `spec-split: launching scaffolder for merged kit::spec !${mr.iid}` +
      (ready ? " (status::ready)" : " (warning: not status::ready)"),
  );

  process.env.CI_MERGE_REQUEST_IID = String(mr.iid);
  process.env.KIT_AGENT_ROLE = "scaffolder";
  process.env.KIT_AGENT_MODE = "split";
  process.env.KIT_MESSAGE = [
    `The kit::spec merge request !${mr.iid} ("${mr.title}") was just merged into ${
      process.env.CI_DEFAULT_BRANCH || "main"
    }.`,
    "Split the merged spec into milestones/epics/tasks:",
    "1. Read `.slopkit/specs/**/SPEC.md`.",
    "2. Call `spec_split_to_plans` with concrete plan items (slug, title, body).",
    "3. For each epic and task, call `mr_open_draft` so Planner gets draft MRs.",
    "4. `mr_comment` on this MR with a summary linking the new MRs.",
    "Do not refine the SPEC further — only split and open drafts.",
  ].join("\n");

  const code = await run("node", [
    "--experimental-strip-types",
    join(agencyRoot, "src/cli/agent-run.ts"),
  ], root);
  process.exit(code);
}

function run(cmd: string, args: string[], cwd: string): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, stdio: "inherit", env: process.env });
    child.on("close", (code) => resolve(code ?? 1));
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
