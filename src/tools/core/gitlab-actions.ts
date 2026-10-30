/**
 * Flue-free tool bodies for the GitLab actions.
 *
 * These are the implementations; `src/tools/gitlab-actions.ts` keeps the
 * `defineTool` wrappers and delegates here. Nothing in this file (or its
 * import graph) may reach `@flue/runtime` — see `no-flue.test.ts`.
 *
 * Durability is injected: `step` is Flue's replay runner in the Flue path and
 * `noStep` in the OpenCode path. Keep the `step` parameter last.
 */
import { errorMessage } from "../../errors.ts";
import { constants } from "node:fs";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { undraftTitle } from "../../gitlab/client.ts";
import { HUMAN, KIT, STATUS, parseMrStatus } from "../../gitlab/labels.ts";
import { agencySessionUrl, withSessionFooter } from "../../runtime/session.ts";
import {
  parseFrontmatter,
  serializeFrontmatter,
} from "../../sync/frontmatter.ts";
import { assertAllowed } from "./acl.ts";
import type { StepRunner } from "../step.ts";
import type { ToolContext } from "../types.ts";

function projectRoot(): string {
  return process.env.CI_PROJECT_DIR || process.cwd();
}


export function attachSessionFooter(
  body: string,
  ctx: Pick<ToolContext, "role" | "projectId" | "mrIid">,
): string {
  if (!ctx.projectId) return body;
  return withSessionFooter(
    body,
    agencySessionUrl({
      projectId: ctx.projectId,
      mrIid: ctx.mrIid,
      role: ctx.role,
    }),
  );
}

export type CommentOutput = {
  posted: boolean;
  noteId: number;
  mrIid: number;
  commitSha: string;
};

export async function comment(
  ctx: ToolContext,
  args: { body: string },
  step: StepRunner,
): Promise<CommentOutput> {
  assertAllowed(ctx, "mr.comment");
  const body = attachSessionFooter(args.body, ctx);
  const mrIid = ctx.mrIid;
  if (mrIid > 0) {
    const note = await step.do("comment", () =>
      ctx.gitlab.createMrNote(mrIid, body),
    );
    return { posted: true, noteId: note.id, mrIid, commitSha: "" };
  }
  const commitSha = ctx.commitSha;
  if (commitSha) {
    const note = await step.do("comment", () =>
      ctx.gitlab.createCommitComment(commitSha, body),
    );
    return { posted: true, noteId: note.id ?? 0, mrIid: 0, commitSha };
  }
  throw new Error("No merge request iid or commit SHA in context");
}

export type PlanItem = {
  kind: "milestone" | "epic" | "task";
  slug: string;
  title: string;
  body: string;
  parentSlug?: string;
};

export type SplitToPlansOutput = {
  written: string[];
  count: number;
  committed: boolean;
};

export async function splitToPlans(
  ctx: ToolContext,
  data: {
    items: PlanItem[];
    specSlug?: string;
    sourceMrIid?: number;
  },
  step: StepRunner,
): Promise<SplitToPlansOutput> {
  assertAllowed(ctx, "spec.splitToPlans");
  const root = projectRoot();
  const written: string[] = [];
  for (const item of data.items) {
    const dirKind = item.kind === "milestone"
      ? "milestones"
      : item.kind === "epic"
      ? "epics"
      : "tasks";
    const rel = join(".slopkit", "plans", dirKind, item.slug, "plan.md");
    const abs = join(root, rel);
    await mkdir(dirname(abs), { recursive: true });
    const body = `${item.body.trim()}\n`;
    const text = serializeFrontmatter({
      title: item.title,
      status: STATUS.draft,
      kind: item.kind,
      ...(item.parentSlug ? { parent: item.parentSlug } : {}),
      ...(data.specSlug ? { spec: data.specSlug } : {}),
      ...(data.sourceMrIid ? { source_mr_iid: data.sourceMrIid } : {}),
      ...(ctx.mrIid ? { split_from_mr_iid: ctx.mrIid } : {}),
    }, body);
    await writeFile(abs, text, "utf8");
    written.push(rel);
  }

  if (ctx.mrIid) {
    const mode = process.env.KIT_AGENT_MODE || "agent";
    const markerName = mode === "epic-split"
      ? `.kit-split-epic-mr-${ctx.mrIid}`
      : `.kit-split-mr-${ctx.mrIid}`;
    const markerRel = join(".slopkit", "plans", markerName);
    await mkdir(dirname(join(root, markerRel)), { recursive: true });
    await writeFile(
      join(root, markerRel),
      `split_at=${new Date().toISOString()}\nitems=${written.length}\n`,
      "utf8",
    );
    written.push(markerRel);
  }

  const defaultBranch = process.env.CI_DEFAULT_BRANCH || "main";
  const shouldCommit = process.env.KIT_AGENT_MODE === "split" ||
    process.env.KIT_AGENT_MODE === "epic-split" ||
    process.env.CI_COMMIT_BRANCH === defaultBranch;
  if (shouldCommit && written.length > 0) {
    const actions: Array<{
      action: "create" | "update";
      filePath: string;
      content: string;
    }> = [];
    for (const rel of written) {
      const content = await readFile(join(root, rel), "utf8");
      const existing = await ctx.gitlab.getFile(rel, defaultBranch);
      actions.push({
        action: (existing ? "update" : "create") as "create" | "update",
        filePath: rel,
        content,
      });
    }
    const mode = process.env.KIT_AGENT_MODE || "split";
    await step.do("commit", async () => {
      await ctx.gitlab.commitFiles({
        branch: defaultBranch,
        commitMessage: mode === "epic-split"
          ? `kit: split tasks from epic` +
            (ctx.mrIid ? ` !${ctx.mrIid}` : "")
          : `kit: split plans from spec` +
            (ctx.mrIid ? ` !${ctx.mrIid}` : ""),
        actions,
      });
      // Flue durable steps reject undefined; return a recorded value.
      return null;
    });
  }

  return { written, count: written.length, committed: shouldCommit };
}

export type OpenDraftInput = {
  kind: "epic" | "task" | "docs" | "spec";
  slug: string;
  title: string;
  planPath?: string;
  paths?: string[];
  sourceBranch?: string;
  description?: string;
  preview?: boolean;
};

export type OpenDraftOutput = {
  mrIid: number;
  webUrl: string;
  sourceBranch: string;
  labels: string[];
};

export async function openDraft(
  ctx: ToolContext,
  data: OpenDraftInput,
  step: StepRunner,
): Promise<OpenDraftOutput> {
  assertAllowed(ctx, "mr.openDraft");
  const root = projectRoot();
  const branch = data.sourceBranch ||
    (data.kind === "epic"
      ? `plan/epic/${data.slug}`
      : data.kind === "docs"
      ? `docs/${data.slug}`
      : data.kind === "spec"
      ? `spec/${data.slug}`
      : `plan/${data.slug}`);
  const defaultBranch = process.env.CI_DEFAULT_BRANCH || "main";
  const commitPaths = data.kind === "docs"
    ? (data.paths ?? [])
    : data.planPath
    ? [data.planPath]
    : [];
  if (commitPaths.length === 0) {
    throw new Error(
      data.kind === "docs"
        ? "docs MR needs paths"
        : "plan file not found: (missing planPath)",
    );
  }

  await step.do("create-branch", async () => {
    await ctx.gitlab.createBranch(branch, defaultBranch);
    // Flue durable steps reject undefined; return a recorded value.
    return null;
  });
  const actions: Array<{
    action: "create" | "update";
    filePath: string;
    content: string;
  }> = [];
  for (const filePath of commitPaths) {
    let content: string;
    try {
      content = await readFile(join(root, filePath), "utf8");
    } catch {
      throw new Error(`file not found: ${filePath}`);
    }
    const existing = await ctx.gitlab.getFile(filePath, branch);
    actions.push({
      action: existing ? "update" : "create",
      filePath,
      content,
    });
  }
  await step.do("commit", async () => {
    await ctx.gitlab.commitFiles({
      branch,
      commitMessage: data.kind === "docs"
        ? `docs: ${data.slug}`
        : data.kind === "spec"
        ? `spec: ${data.slug}`
        : `plan: ${data.slug}`,
      actions,
    });
    // Flue durable steps reject undefined; return a recorded value.
    return null;
  });

  const labels = data.kind === "docs"
    ? [KIT.docs, STATUS.readyForReview, ...(data.preview ? [KIT.preview] : [])]
    : data.kind === "spec"
    ? [KIT.spec, ...(ctx.role === "guardian" ? [KIT.protector] : []), STATUS.draft]
    : [data.kind === "epic" ? KIT.epic : KIT.task, STATUS.draft];
  const defaultDescription = data.kind === "docs"
    ? `Documentation follow-up.\n\nOpened by SlopKit documenter.`
    : data.kind === "spec"
    ? `Spec: \`${data.planPath}\`\n\nOpened by SlopKit ${ctx.role}.`
    : `Plan: \`${data.planPath}\`\n\nOpened by SlopKit scaffolder.`;
  const mr = await step.do("open-mr", async () => {
    const created = await ctx.gitlab.createMergeRequest({
      sourceBranch: branch,
      targetBranch: defaultBranch,
      title: data.title,
      description: data.description || defaultDescription,
      labels,
      draft: data.kind !== "docs",
    });
    // Record only the small identity, not the whole MR payload.
    return { iid: created.iid, web_url: created.web_url };
  });

  // Record the MR on the plan file itself.
  //
  // This is the only durable spec → epic → task edge: labels carry the kind and
  // nothing carries the parent, so a plan without its own iid cannot be joined
  // to the MR it describes. The link is committed to the same branch (so the MR
  // shows it) and written to the workdir copy (so a later agent commit does not
  // revert it).
  //
  // Docs are skipped: they commit a list of files and are not part of the tree.
  if (data.kind !== "docs" && data.planPath) {
    const planPath = data.planPath;
    await step.do("link-plan", async () => {
      const content = await readFile(join(root, planPath), "utf8");
      const existing = parseFrontmatter(content);
      if (existing.frontmatter.mr_iid === mr.iid) return null;
      const next = serializeFrontmatter(
        { ...existing.frontmatter, mr_iid: mr.iid },
        existing.body,
      );
      await ctx.gitlab.commitFiles({
        branch,
        commitMessage: `plan: link ${data.slug} to !${mr.iid}`,
        actions: [{ action: "update", filePath: planPath, content: next }],
      });
      await writeFile(join(root, planPath), next, "utf8");
      return null;
    });
  }

  return {
    mrIid: mr.iid,
    webUrl: mr.web_url,
    sourceBranch: branch,
    labels,
  };
}

export type PushBranchInput = {
  commitMessage: string;
  paths: string[];
  branch?: string;
};

export type PushBranchOutput = {
  pushed: boolean;
  reason: string;
  branch: string;
  files: string[];
};

export async function pushBranch(
  ctx: ToolContext,
  data: PushBranchInput,
  step: StepRunner,
): Promise<PushBranchOutput> {
  assertAllowed(ctx, "git.pushBranch");
  // The whole push is one durable step: recovery replays the recorded
  // outcome instead of re-reading files (which would report "unchanged"
  // and hide that the push already happened).
  return await step.do("push", async () => {
    const root = projectRoot();
    const branch = await resolvePushBranch(ctx, data.branch);
    if (!branch) throw new Error("No branch to push to");

    const actions: Array<{
      action: "create" | "update";
      filePath: string;
      content: string;
    }> = [];
    for (const rel of data.paths) {
      const abs = join(root, rel);
      await access(abs, constants.R_OK);
      const content = await readFile(abs, "utf8");
      const existing = await ctx.gitlab.getFile(rel, branch);
      // Skip unchanged files — GitLab will happily create an empty commit
      // for an update with identical content.
      if (existing === content) continue;
      actions.push({
        action: existing === null ? "create" : "update",
        filePath: rel,
        content,
      });
    }
    if (actions.length === 0) {
      return {
        pushed: false,
        reason: data.paths.length === 0 ? "no paths" : "unchanged",
        branch,
        files: [],
      };
    }
    await ctx.gitlab.commitFiles({
      branch,
      commitMessage: data.commitMessage,
      actions,
    });
    return {
      pushed: true,
      reason: "",
      branch,
      files: actions.map((a) => a.filePath),
    };
  });
}

export type MergeOutput = Record<string, string | boolean>;

export async function merge(
  ctx: ToolContext,
  data: { mrIid?: number },
  step: StepRunner,
): Promise<MergeOutput> {
  assertAllowed(ctx, "mr.merge");
  const mrIid = data.mrIid ?? ctx.mrIid;
  if (!mrIid) throw new Error("No merge request iid in context");
  const mr = await ctx.gitlab.getMergeRequest(mrIid);
  if (mr.state === "merged") {
    return { merged: true, reason: "already_merged" };
  }
  const labels = data.mrIid !== undefined
    ? mr.labels
    : await ctx.getCurrentLabels();
  const status = parseMrStatus(labels);
  const docsMerge = ctx.role === "documenter" &&
    labels.includes(KIT.docs) &&
    (status === STATUS.deployApproved ||
      (status === STATUS.approved && !labels.includes(KIT.preview)));
  const specMerge = ctx.role === "guardian" &&
    labels.includes(KIT.spec) && labels.includes(KIT.protector);
  if (!docsMerge && !specMerge && status !== STATUS.deployApproved) {
    return {
      merged: false,
      reason: "not_deploy_approved",
      status: status ?? "",
    };
  }
  // The human gate. A guardian's protector spec is documentation only, so it
  // keeps its own lane; everything else waits for `human::approved`, which the
  // relay writes when a person approves the MR in GitLab. No agent can set it.
  if (!specMerge && !labels.includes(HUMAN.approved)) {
    return {
      merged: false,
      reason: "not_human_approved",
      status: status ?? "",
    };
  }
  // A guardian spec is documentation only. Do not block its merge on the
  // project's (slow, unrelated) CI — that wait can exceed the runtime's
  // per-turn work timeout. Fix MRs still require a green pipeline.
  if (!specMerge) {
    const pipelines = await ctx.gitlab.listMergeRequestPipelines(mrIid);
    const latest = pipelines[0];
    if (latest && latest.status !== "success") {
      return {
        merged: false,
        reason: "pipeline_not_green",
        pipelineStatus: latest.status,
        webUrl: latest.web_url ?? "",
      };
    }
  }
  if (mr.has_conflicts) {
    return {
      merged: false,
      reason: "conflicts",
      targetBranch: mr.target_branch,
    };
  }
  if (mr.draft) {
    await step.do("undraft", () =>
      ctx.gitlab.updateMergeRequest(mrIid, {
        draft: false,
        title: undraftTitle(mr.title),
      }),
    );
  }
  try {
    const merged = await step.do("merge", async () => {
      const result = await ctx.gitlab.mergeMergeRequest(mrIid, {
        sha: mr.sha,
      });
      return { state: result.state, web_url: result.web_url };
    });
    return { merged: merged.state === "merged", webUrl: merged.web_url };
  } catch (error) {
    const message = errorMessage(error);
    if (/409|cannot be merged|conflict/i.test(message)) {
      return {
        merged: false,
        reason: "conflicts",
        targetBranch: mr.target_branch,
      };
    }
    throw error;
  }
}

/** Prefer explicit arg → CI MR source branch env → MR API → commit ref. */
export async function resolvePushBranch(
  ctx: Pick<ToolContext, "mrIid" | "gitlab">,
  explicit?: string,
): Promise<string> {
  if (explicit?.trim()) return explicit.trim();
  const fromCi = (process.env.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME || "").trim();
  if (fromCi && fromCi !== "HEAD") return fromCi;
  if (ctx.mrIid) {
    const mr = await ctx.gitlab.getMergeRequest(ctx.mrIid);
    if (mr.source_branch) return mr.source_branch;
  }
  const ref = (process.env.CI_COMMIT_REF_NAME || "").trim();
  if (ref && ref !== "HEAD") return ref;
  return "";
}
