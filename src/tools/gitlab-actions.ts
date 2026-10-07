import { constants } from "node:fs";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { defineTool } from "@flue/runtime";
import * as v from "valibot";
import { undraftTitle } from "../gitlab/client.ts";
import { KIT, STATUS, parseMrStatus } from "../gitlab/labels.ts";
import { agencySessionUrl, withSessionFooter } from "../runtime/session.ts";
import { serializeFrontmatter } from "../sync/frontmatter.ts";
import { isToolAllowed } from "./acl.ts";
import type { ToolContext, ToolName } from "./types.ts";
import { ToolNotAllowedError } from "./types.ts";

function projectRoot(): string {
  return process.env.CI_PROJECT_DIR || process.cwd();
}

function assertAllowed(ctx: ToolContext, tool: ToolName): void {
  if (!isToolAllowed(ctx.role, tool)) {
    throw new ToolNotAllowedError(ctx.role, tool);
  }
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

export function createCommentTool(ctx: ToolContext) {
  assertAllowed(ctx, "mr.comment");
  return defineTool({
    name: "mr_comment",
    description:
      "Post a comment on the current merge request so the human can read and reply. On a direct default-branch push (no source MR), this posts a commit comment instead. Use this to ask questions, summarize progress, and talk to the user.",
    input: v.object({ body: v.string() }),
    durable: true,
    async run({ data, step }) {
      const body = attachSessionFooter(data.body, ctx);
      const mrIid = ctx.mrIid;
      if (mrIid > 0) {
        const note = await step.do("comment", () =>
          ctx.gitlab.createMrNote(mrIid, body),
        );
        return {
          output: {
            posted: true,
            noteId: note.id,
            mrIid,
            commitSha: "",
          },
        };
      }
      const commitSha = ctx.commitSha;
      if (commitSha) {
        const note = await step.do("comment", () =>
          ctx.gitlab.createCommitComment(commitSha, body),
        );
        return {
          output: {
            posted: true,
            noteId: note.id ?? 0,
            mrIid: 0,
            commitSha,
          },
        };
      }
      throw new Error("No merge request iid or commit SHA in context");
    },
  });
}

const planItemSchema = v.object({
  kind: v.picklist(["milestone", "epic", "task"]),
  slug: v.string(),
  title: v.string(),
  body: v.string(),
  parentSlug: v.optional(v.string()),
});

export function createSplitToPlansTool(ctx: ToolContext) {
  assertAllowed(ctx, "spec.splitToPlans");
  return defineTool({
    name: "spec_split_to_plans",
    description:
      "Write milestone/epic/task plan files under `.slopkit/plans/`. Mode=split (merged kit::spec): epics (+ optional milestone files) or one tiny task — never epic+tasks together. Mode=epic-split (merged kit::epic): task items only under that epic. Prefer fewer items; never emit verify-already-done work or per-file fan-out. Writes `.kit-split-mr-{iid}` or `.kit-split-epic-mr-{iid}` marker. Does not open MRs — use mr_open_draft for that.",
    input: v.object({
      items: v.array(planItemSchema),
      specSlug: v.optional(v.string()),
      sourceMrIid: v.optional(v.number()),
    }),
    durable: true,
    async run({ data, step }) {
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

      return {
        output: {
          written,
          count: written.length,
          committed: shouldCommit,
        },
      };
    },
  });
}

export function createOpenDraftTool(ctx: ToolContext) {
  assertAllowed(ctx, "mr.openDraft");
  return defineTool({
    name: "mr_open_draft",
    description:
      "Create a merge request. Epic/task plans: draft kit::epic / kit::task. Spec: draft kit::spec on a spec/ branch. Docs: kit::docs + status::ready-for-review (undraft), optional kit::preview. Commits files onto a new branch via the GitLab API.",
    input: v.object({
      kind: v.picklist(["epic", "task", "docs", "spec"]),
      slug: v.string(),
      title: v.string(),
      planPath: v.optional(v.string()),
      paths: v.optional(v.array(v.string())),
      sourceBranch: v.optional(v.string()),
      description: v.optional(v.string()),
      preview: v.optional(v.boolean()),
    }),
    durable: true,
    async run({ data, step }) {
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

      return {
        output: {
          mrIid: mr.iid,
          webUrl: mr.web_url,
          sourceBranch: branch,
          labels,
        },
      };
    },
  });
}

export function createPushBranchTool(ctx: ToolContext) {
  assertAllowed(ctx, "git.pushBranch");
  return defineTool({
    name: "git_push_branch",
    description:
      "Commit local file changes and push them to this MR's source branch via the GitLab commits API (no raw git credentials). Omit `branch` to resolve the MR source branch automatically. After `mr_open_draft`, pass `branch` (the docs/plan branch) — detached HEAD in document mode is the default branch, not the docs branch. Do not shell out to discover the branch.",
    input: v.object({
      commitMessage: v.string(),
      paths: v.array(v.string()),
      branch: v.optional(v.string()),
    }),
    durable: true,
    async run({ data, step }) {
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
            output: {
              pushed: false,
              reason: data.paths.length === 0 ? "no paths" : "unchanged",
              branch,
              files: [],
            },
          };
        }
        await ctx.gitlab.commitFiles({
          branch,
          commitMessage: data.commitMessage,
          actions,
        });
        return {
          output: {
            pushed: true,
            reason: "",
            branch,
            files: actions.map((a) => a.filePath),
          },
        };
      });
    },
  });
}

function mergeToolOutput(output: Record<string, string | boolean>) {
  return { output };
}

export function createMergeTool(ctx: ToolContext) {
  assertAllowed(ctx, "mr.merge");
  return defineTool({
    name: "mr_merge",
    description:
      "Merge this MR after tester deploy-approval when the latest pipeline is green, or when there is no pipeline. " +
      "Documenter may also merge kit::docs from status::approved when kit::preview is absent. " +
      "Guardian may also merge its own kit::spec (pass mrIid when the session has no MR context); a spec is documentation-only so its merge is not gated on the project pipeline. " +
      "If the pipeline failed, fix CI, push, and call again. " +
      "If GitLab reports conflicts, merge the target branch into this MR branch, resolve, push, wait for green, then call again. " +
      "Do not use raw glab.",
    input: v.object({ mrIid: v.optional(v.number()) }),
    durable: true,
    async run({ data, step }) {
      const mrIid = data.mrIid ?? ctx.mrIid;
      if (!mrIid) throw new Error("No merge request iid in context");
      const mr = await ctx.gitlab.getMergeRequest(mrIid);
      if (mr.state === "merged") {
        return mergeToolOutput({ merged: true, reason: "already_merged" });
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
        return mergeToolOutput({
          merged: false,
          reason: "not_deploy_approved",
          status: status ?? "",
        });
      }
      // A guardian spec is documentation only. Do not block its merge on the
      // project's (slow, unrelated) CI — that wait can exceed the runtime's
      // per-turn work timeout. Fix MRs still require a green pipeline.
      if (!specMerge) {
        const pipelines = await ctx.gitlab.listMergeRequestPipelines(mrIid);
        const latest = pipelines[0];
        if (latest && latest.status !== "success") {
          return mergeToolOutput({
            merged: false,
            reason: "pipeline_not_green",
            pipelineStatus: latest.status,
            webUrl: latest.web_url ?? "",
          });
        }
      }
      if (mr.has_conflicts) {
        return mergeToolOutput({
          merged: false,
          reason: "conflicts",
          targetBranch: mr.target_branch,
        });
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
        return mergeToolOutput({
          merged: merged.state === "merged",
          webUrl: merged.web_url,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/409|cannot be merged|conflict/i.test(message)) {
          return mergeToolOutput({
            merged: false,
            reason: "conflicts",
            targetBranch: mr.target_branch,
          });
        }
        throw error;
      }
    },
  });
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
