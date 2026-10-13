/**
 * Flue wrappers for the GitLab actions. The bodies live in
 * `src/tools/core/gitlab-actions.ts` (Flue-free, shared with the OpenCode
 * adapters); this file only builds the valibot schemas and passes Flue's
 * durable `step` through.
 */
import { defineTool } from "@flue/runtime";
import * as v from "valibot";
import {
  comment,
  merge,
  openDraft,
  pushBranch,
  splitToPlans,
} from "./core/gitlab-actions.ts";
import type { ToolContext } from "./types.ts";

export { attachSessionFooter, resolvePushBranch } from "./core/gitlab-actions.ts";

export function createCommentTool(ctx: ToolContext) {
  return defineTool({
    name: "mr_comment",
    description:
      "Post a comment on the current merge request so the human can read and reply. On a direct default-branch push (no source MR), this posts a commit comment instead. Use this to ask questions, summarize progress, and talk to the user.",
    input: v.object({ body: v.string() }),
    durable: true,
    async run({ data, step }) {
      return { output: await comment(ctx, { body: data.body }, step) };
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
      return {
        output: await splitToPlans(
          ctx,
          {
            items: data.items,
            ...(data.specSlug !== undefined
              ? { specSlug: data.specSlug }
              : {}),
            ...(data.sourceMrIid !== undefined
              ? { sourceMrIid: data.sourceMrIid }
              : {}),
          },
          step,
        ),
      };
    },
  });
}

export function createOpenDraftTool(ctx: ToolContext) {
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
      return {
        output: await openDraft(
          ctx,
          {
            kind: data.kind,
            slug: data.slug,
            title: data.title,
            ...(data.planPath !== undefined
              ? { planPath: data.planPath }
              : {}),
            ...(data.paths !== undefined ? { paths: data.paths } : {}),
            ...(data.sourceBranch !== undefined
              ? { sourceBranch: data.sourceBranch }
              : {}),
            ...(data.description !== undefined
              ? { description: data.description }
              : {}),
            ...(data.preview !== undefined ? { preview: data.preview } : {}),
          },
          step,
        ),
      };
    },
  });
}

export function createPushBranchTool(ctx: ToolContext) {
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
      return {
        output: await pushBranch(
          ctx,
          {
            commitMessage: data.commitMessage,
            paths: data.paths,
            ...(data.branch !== undefined ? { branch: data.branch } : {}),
          },
          step,
        ),
      };
    },
  });
}

export function createMergeTool(ctx: ToolContext) {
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
      return {
        output: await merge(
          ctx,
          { ...(data.mrIid !== undefined ? { mrIid: data.mrIid } : {}) },
          step,
        ),
      };
    },
  });
}
