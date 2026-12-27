/**
 * Flue wrappers for the GitLab actions. The bodies live in
 * `src/tools/core/gitlab-actions.ts` (Flue-free, shared with the OpenCode
 * adapters); this file only builds the valibot schemas and passes Flue's
 * durable `step` through.
 */
import { defineTool } from "@flue/runtime";
import * as v from "valibot";
import {
  DESCRIPTION_SECTIONS,
  updateDescription,
} from "./core/description.ts";
import { retypeMr } from "./core/retype.ts";
import {
  askHuman,
  comment,
  merge,
  openDraft,
  pushBranch,
  splitToPlans,
} from "./core/gitlab-actions.ts";
import { restartJob } from "./core/restart-job.ts";
import type { ToolContext } from "./types.ts";
import {
  ASK_HUMAN_DESCRIPTION,
  MERGE_DESCRIPTION,
  MR_COMMENT_DESCRIPTION,
  OPEN_DRAFT_DESCRIPTION,
  OPEN_DRAFT_KINDS,
  PLAN_ITEM_KINDS,
  PUSH_BRANCH_DESCRIPTION,
  RESTART_JOB_ARG_DESCRIPTION,
  RESTART_JOB_DESCRIPTION,
  RESTART_REASON_ARG_DESCRIPTION,
  RETYPE_DESCRIPTION,
  SPLIT_TO_PLANS_DESCRIPTION,
  UPDATE_DESCRIPTION_DESCRIPTION,
} from "./metadata.ts";

export function createCommentTool(ctx: ToolContext) {
  return defineTool({
    name: "mr_comment",
    description: MR_COMMENT_DESCRIPTION,
    input: v.object({
      body: v.string(),
      images: v.optional(v.array(v.object({
        path: v.string(),
        caption: v.optional(v.string()),
      }))),
    }),
    durable: true,
    async run({ data, step }) {
      return {
        output: await comment(
          ctx,
          {
            body: data.body,
            ...(data.images !== undefined ? { images: data.images } : {}),
          },
          step,
        ),
      };
    },
  });
}

const planItemSchema = v.object({
  kind: v.picklist(PLAN_ITEM_KINDS),
  slug: v.string(),
  title: v.string(),
  body: v.string(),
  parentSlug: v.optional(v.string()),
});

export function createSplitToPlansTool(ctx: ToolContext) {
  return defineTool({
    name: "spec_split_to_plans",
    description: SPLIT_TO_PLANS_DESCRIPTION,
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
    description: OPEN_DRAFT_DESCRIPTION,
    input: v.object({
      kind: v.picklist(OPEN_DRAFT_KINDS),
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
    description: PUSH_BRANCH_DESCRIPTION,
    input: v.object({
      commitMessage: v.string(),
      paths: v.array(v.string()),
      removals: v.optional(v.array(v.string())),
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
            ...(data.removals !== undefined
              ? { removals: data.removals }
              : {}),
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
    description: MERGE_DESCRIPTION,
    input: v.object({ mrIid: v.optional(v.number()) }),
    durable: true,
    async run({ data, step }) {
      return {
        output: await merge(
          ctx,
          data.mrIid !== undefined ? { mrIid: data.mrIid } : {},
          step,
        ),
      };
    },
  });
}

export function createAskHumanTool(ctx: ToolContext) {
  return defineTool({
    name: "mr_ask_human",
    description: ASK_HUMAN_DESCRIPTION,
    input: v.object({
      question: v.string(),
      mrIid: v.optional(v.number()),
    }),
    durable: true,
    async run({ data, step }) {
      return {
        output: await askHuman(
          ctx,
          {
            question: data.question,
            ...(data.mrIid !== undefined ? { mrIid: data.mrIid } : {}),
          },
          step,
        ),
      };
    },
  });
}

export function createRestartJobTool(ctx: ToolContext) {
  return defineTool({
    name: "mr_restart_job",
    description: RESTART_JOB_DESCRIPTION,
    input: v.object({
      job: v.pipe(v.string(), v.description(RESTART_JOB_ARG_DESCRIPTION)),
      reason: v.pipe(v.string(), v.description(RESTART_REASON_ARG_DESCRIPTION)),
    }),
    durable: true,
    async run({ data, step }) {
      return { output: await restartJob(ctx, data, step) };
    },
  });
}

export function createRetypeTool(ctx: ToolContext) {
  return defineTool({
    name: "mr_retype",
    description: RETYPE_DESCRIPTION,
    input: v.object({
      kind: v.picklist(["spec", "epic", "task"] as const),
      title: v.optional(v.string()),
      description: v.optional(v.string()),
    }),
    durable: true,
    async run({ data, step }) {
      return {
        output: await retypeMr(
          ctx,
          {
            kind: data.kind,
            ...(data.title !== undefined ? { title: data.title } : {}),
            ...(data.description !== undefined
              ? { description: data.description }
              : {}),
          },
          step,
        ),
      };
    },
  });
}

export function createUpdateDescriptionTool(ctx: ToolContext) {
  return defineTool({
    name: "mr_update_description",
    description: UPDATE_DESCRIPTION_DESCRIPTION,
    input: v.object({
      section: v.picklist(DESCRIPTION_SECTIONS),
      markdown: v.string(),
      mrIid: v.optional(v.number()),
    }),
    durable: true,
    async run({ data, step }) {
      return {
        output: await updateDescription(
          ctx,
          {
            section: data.section,
            markdown: data.markdown,
            ...(data.mrIid !== undefined ? { mrIid: data.mrIid } : {}),
          },
          step,
        ),
      };
    },
  });
}
