#!/usr/bin/env node
/**
 * CI entry for kit:agent:* — preflight (skip loops) then flue run with MR context.
 *
 * Env:
 *   KIT_AGENT_ROLE, KIT_MESSAGE, KIT_AGENCY_ROOT, KIT_AGENT_MODE (optional: split)
 *   CI_PROJECT_ID, CI_MERGE_REQUEST_IID | KIT_MR_IID, CI_MERGE_REQUEST_ID, CI_JOB_ID
 *   GITLAB_TOKEN | GITLAB_GROUP_ACCESS_TOKEN
 *   CI_PIPELINE_SOURCE=api|trigger → checkout refs/merge-requests/:iid/head
 *
 * Flue conversation id is kit-mr-{gitlabMrId}-{role} (global MR id, not !iid).
 * History is kept across CI runs for that MR+role pair.
 */
import { access } from "node:fs/promises";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { flueConversationId } from "../agent-ci/conversation-id.ts";
import { gatherPreflightFromGitLab } from "../agent-ci/preflight.ts";
import { createGitLabClient } from "../gitlab/client.ts";
import type { AgentRole } from "../gitlab/labels.ts";
import { stripNextLabelForRole } from "../gitlab/labels.ts";
import { appendRoleTimeline } from "../memory/append-timeline.ts";
import { prewarmMemoryRepo } from "../memory/peek.ts";

async function main() {
  const role = process.env.KIT_AGENT_ROLE;
  if (!role) throw new Error("KIT_AGENT_ROLE required");

  const agencyRoot = process.env.KIT_AGENCY_ROOT;
  if (!agencyRoot) throw new Error("KIT_AGENCY_ROOT required");

  // Prefer per-agent PAT when CI injected KIT_TOKEN_<ROLE>.
  const roleTokenVar = `KIT_TOKEN_${role.toUpperCase()}`;
  const roleToken = process.env[roleTokenVar] || "";
  if (roleToken) {
    process.env.GITLAB_TOKEN = roleToken;
    console.log(`agent-run: using ${roleTokenVar} for GitLab auth`);
  } else {
    console.warn(
      `agent-run: ${roleTokenVar} unset — falling back to GITLAB_TOKEN / group token (comments will look like the shared bot)`,
    );
  }

  const mode = process.env.KIT_AGENT_MODE || "agent";
  const projectId = process.env.CI_PROJECT_ID || "";
  if (!process.env.CI_MERGE_REQUEST_IID && process.env.KIT_MR_IID) {
    process.env.CI_MERGE_REQUEST_IID = process.env.KIT_MR_IID;
  }
  const mrIid = Number(process.env.CI_MERGE_REQUEST_IID || "0");
  const token = process.env.GITLAB_TOKEN ||
    process.env.GITLAB_GROUP_ACCESS_TOKEN || "";
  const apiUrl = process.env.CI_API_V4_URL ||
    `https://${process.env.GITLAB_HOST || "gitlab.techtailors.net"}/api/v4`;

  // Detached MR checkouts lack CI_MERGE_REQUEST_SOURCE_BRANCH_NAME on some paths;
  // resolve once so git_push_branch (and agents) do not hunt for it.
  if (token && projectId && mrIid) {
    await ensureMrSourceBranchEnv({ apiUrl, token, projectId, mrIid });
  }

  let baseMessage = process.env.KIT_MESSAGE ||
    `Run the ${role} agent for this merge request.`;
  const sourceBranch = (process.env.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME || "")
    .trim();
  if (sourceBranch) {
    baseMessage =
      `${baseMessage}\n\nMR source branch: \`${sourceBranch}\` (omit \`branch\` on \`git_push_branch\`; detached HEAD is normal).`;
  }
  const noteBody = (process.env.KIT_NOTE_BODY || "").trim();
  if (noteBody) {
    baseMessage =
      `${baseMessage}\n\n## Latest human note\n\n${noteBody}`;
  }
  const currentJobId = process.env.CI_JOB_ID
    ? Number(process.env.CI_JOB_ID)
    : undefined;
  const root = process.env.CI_PROJECT_DIR || process.cwd();

  // Commit authorship for GitLab commits API (when identity env is set).
  if (!process.env.GIT_AUTHOR_NAME) {
    const { identityForRole } = await import("../agents/identities.ts");
    const id = identityForRole(role);
    if (id) {
      process.env.GIT_AUTHOR_NAME = id.name;
      process.env.GIT_AUTHOR_EMAIL = id.email;
      process.env.GIT_COMMITTER_NAME = id.name;
      process.env.GIT_COMMITTER_EMAIL = id.email;
    }
  }

  if (mode === "split" && mrIid) {
    const marker = join(root, ".slopkit", "plans", `.kit-split-mr-${mrIid}`);
    try {
      await access(marker);
      console.log(`skip: split marker already present (${marker})`);
      process.exit(0);
    } catch {
      // continue
    }
  }

  // Consume one-shot next::<this role> only (leave other next::* queued).
  if (token && projectId && mrIid && mode !== "split") {
    await clearNextLabelForRole({
      apiUrl,
      token,
      projectId,
      mrIid,
      role: role as AgentRole,
    });
  }

  // Webhook pipelines land on the default branch — switch to the MR head.
  const webhookPipeline =
    process.env.CI_PIPELINE_SOURCE === "api" ||
    process.env.CI_PIPELINE_SOURCE === "trigger";
  if (webhookPipeline && mrIid && mode !== "split") {
    await checkoutMrHead(mrIid, root);
  }

  let message = baseMessage;
  if (token && projectId && mrIid && mode !== "split") {
    const decision = await gatherPreflightFromGitLab({
      env: { apiUrl, token, projectId, mrIid },
      role,
      currentJobId: Number.isFinite(currentJobId) ? currentJobId : undefined,
      baseMessage,
    });
    if (decision.skip) {
      console.log(`skip: ${decision.reason}`);
      process.exit(0);
    }
    message = decision.message;
    if (decision.priorSuccessAt) {
      console.log(
        `re-run: prior success at ${decision.priorSuccessAt}; human activity detected`,
      );
    } else {
      console.log("preflight: first run for this role on this MR");
    }
  } else if (mode === "split" && token && projectId && mrIid) {
    const decision = await gatherPreflightFromGitLab({
      env: { apiUrl, token, projectId, mrIid },
      role,
      currentJobId: Number.isFinite(currentJobId) ? currentJobId : undefined,
      baseMessage,
    });
    message = decision.skip ? baseMessage : decision.message;
    console.log("preflight: split mode (ignore prior scaffolder success latch)");
  } else if (!token || !projectId || !mrIid) {
    console.warn(
      "agent-run: missing token/project/MR — running without preflight gate",
    );
  }

  const mrId = await resolveGitlabMrId({
    apiUrl,
    token,
    projectId,
    mrIid,
  });
  const agentFile = `${agencyRoot}/src/agents/${role}.ts`;
  const convId = flueConversationId({
    mrId,
    role,
    mode,
  });
  const data = JSON.stringify({
    projectId,
    mrIid,
    mrId,
    role,
  });

  console.log(`flue conversation id=${convId}`);
  try {
    await prewarmMemoryRepo(role as AgentRole);
  } catch (err) {
    console.warn("memory prewarm failed:", err);
  }
  const code = await run("npx", [
    "flue",
    "run",
    agentFile,
    "--id",
    convId,
    "--data",
    data,
    "--message",
    message,
  ], root);
  try {
    await appendRoleTimeline({
      role: role as AgentRole,
      summary: { jobSuccess: code === 0 },
    });
  } catch (err) {
    console.warn("memory timeline append failed:", err);
  }
  process.exit(code);
}

/** GitLab global MR id (CI_MERGE_REQUEST_ID), else fetch by project+iid. */
export async function resolveGitlabMrId(opts: {
  apiUrl: string;
  token: string;
  projectId: string;
  mrIid: number;
}): Promise<number> {
  const fromCi = Number(process.env.CI_MERGE_REQUEST_ID || "0");
  if (Number.isFinite(fromCi) && fromCi > 0) return fromCi;
  if (!opts.token || !opts.projectId || !opts.mrIid) {
    throw new Error(
      "resolveGitlabMrId: need CI_MERGE_REQUEST_ID or token+project+iid",
    );
  }
  const client = createGitLabClient({
    apiUrl: opts.apiUrl,
    token: opts.token,
    projectId: opts.projectId,
  });
  const mr = await client.getMergeRequest(opts.mrIid);
  if (!mr.id || mr.id <= 0) {
    throw new Error(
      `resolveGitlabMrId: MR !${opts.mrIid} response missing global id`,
    );
  }
  return mr.id;
}

async function clearNextLabelForRole(opts: {
  apiUrl: string;
  token: string;
  projectId: string;
  mrIid: number;
  role: AgentRole;
}): Promise<void> {
  const client = createGitLabClient({
    apiUrl: opts.apiUrl,
    token: opts.token,
    projectId: opts.projectId,
  });
  const mr = await client.getMergeRequest(opts.mrIid);
  const stripped = stripNextLabelForRole(mr.labels, opts.role);
  if (stripped.length === mr.labels.length) return;
  await client.updateMergeRequest(opts.mrIid, {
    labels: stripped.join(","),
  });
  console.log(
    `agent-run: cleared next::${opts.role} on !${opts.mrIid}`,
  );
}

async function ensureMrSourceBranchEnv(opts: {
  apiUrl: string;
  token: string;
  projectId: string;
  mrIid: number;
}): Promise<void> {
  const existing = (process.env.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME || "")
    .trim();
  if (existing && existing !== "HEAD") return;
  const client = createGitLabClient({
    apiUrl: opts.apiUrl,
    token: opts.token,
    projectId: opts.projectId,
  });
  const mr = await client.getMergeRequest(opts.mrIid);
  if (!mr.source_branch) return;
  process.env.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME = mr.source_branch;
  console.log(
    `agent-run: CI_MERGE_REQUEST_SOURCE_BRANCH_NAME=${mr.source_branch}`,
  );
}

function checkoutMrHead(mrIid: number, cwd: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const ref = `refs/merge-requests/${mrIid}/head`;
    const child = spawn(
      "bash",
      [
        "-lc",
        `git fetch origin "${ref}:kit-mr-${mrIid}" && git checkout "kit-mr-${mrIid}"`,
      ],
      { cwd, stdio: "inherit", env: process.env },
    );
    child.on("close", (code) => {
      if (code === 0) resolve();
      else reject(new Error(`checkout MR !${mrIid} head failed (exit ${code})`));
    });
  });
}

function run(
  cmd: string,
  args: string[],
  cwd: string,
): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd,
      stdio: "inherit",
      env: process.env,
    });
    child.on("close", (code) => resolve(code ?? 1));
  });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
