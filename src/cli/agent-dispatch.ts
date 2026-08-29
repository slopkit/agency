#!/usr/bin/env node
/**
 * Trigger-pipeline dispatcher: note / MR webhook → pick agent role from labels
 * → run agent-run (with MR checkout).
 *
 * Env:
 *   KIT_EVENT (note|merge_request), KIT_MR_IID | KIT_IID
 *   KIT_NOTE_BODY (optional), KIT_MESSAGE (optional)
 *   KIT_AGENCY_ROOT, GITLAB_TOKEN, CI_PROJECT_ID, …
 */
import { spawn } from "node:child_process";
import { join } from "node:path";
import { createGitLabClient } from "../gitlab/client.ts";
import { KIT, STATUS, type AgentRole } from "../gitlab/labels.ts";

export function roleFromLabels(labels: string[]): AgentRole | null {
  const set = new Set(labels);
  if (set.has(STATUS.readyForReview)) return "reviewer";
  if (set.has(STATUS.testing) || set.has(STATUS.approved)) return "tester";
  if (set.has(KIT.task)) {
    if (
      set.has(STATUS.ready) ||
      set.has(STATUS.changesRequested) ||
      set.has(STATUS.inProgress)
    ) {
      return "developer";
    }
    if (set.has(STATUS.draft)) return "planner";
  }
  if (set.has(KIT.epic) && set.has(STATUS.draft)) return "planner";
  if (set.has(KIT.spec)) return "scaffolder";
  return null;
}

async function main() {
  const event = process.env.KIT_EVENT || "";
  if (event !== "note" && event !== "merge_request") {
    console.log(`dispatch: ignore KIT_EVENT=${event || "(empty)"}`);
    process.exit(0);
  }

  const mrIid = Number(
    process.env.KIT_MR_IID || process.env.KIT_IID ||
      process.env.CI_MERGE_REQUEST_IID || "0",
  );
  const projectId = process.env.CI_PROJECT_ID || "";
  const token = process.env.GITLAB_TOKEN ||
    process.env.GITLAB_GROUP_ACCESS_TOKEN || "";
  const apiUrl = process.env.CI_API_V4_URL ||
    `https://${process.env.GITLAB_HOST || "gitlab.techtailors.net"}/api/v4`;
  const agencyRoot = process.env.KIT_AGENCY_ROOT;
  if (!agencyRoot) throw new Error("KIT_AGENCY_ROOT required");
  if (!token || !projectId || !mrIid) {
    throw new Error("token, CI_PROJECT_ID, and KIT_MR_IID required");
  }

  const gitlab = createGitLabClient({ apiUrl, projectId, token });
  const mr = await gitlab.getMergeRequest(mrIid);
  const role = roleFromLabels(mr.labels ?? []);
  if (!role) {
    console.log(
      `dispatch: no agent for !${mrIid} labels=[${
        (mr.labels ?? []).join(", ")
      }]`,
    );
    process.exit(0);
  }

  const noteBody = (process.env.KIT_NOTE_BODY || "").trim();
  const base = process.env.KIT_MESSAGE ||
    (event === "note"
      ? `Human commented on !${mrIid}. Respond with mr_comment and continue the work.`
      : `Merge request !${mrIid} was updated (${
        process.env.KIT_ACTION || "update"
      }). Continue for role ${role}.`);
  const message = noteBody
    ? `${base}\n\n## Latest human note\n\n${noteBody}`
    : base;

  process.env.KIT_AGENT_ROLE = role;
  process.env.KIT_MESSAGE = message;
  process.env.CI_MERGE_REQUEST_IID = String(mrIid);
  process.env.KIT_MR_IID = String(mrIid);
  // Force a real run path; preflight still skips pure loops without new notes/labels.
  process.env.KIT_AGENT_MODE = process.env.KIT_AGENT_MODE || "agent";

  console.log(
    `dispatch: !${mrIid} event=${event} role=${role} branch=${mr.source_branch}`,
  );

  const code = await run("node", [
    "--experimental-strip-types",
    join(agencyRoot, "src/cli/agent-run.ts"),
  ], process.env.CI_PROJECT_DIR || process.cwd());
  process.exit(code);
}

function run(cmd: string, args: string[], cwd: string): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, stdio: "inherit", env: process.env });
    child.on("close", (code) => resolve(code ?? 1));
  });
}

import { pathToFileURL } from "node:url";

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
