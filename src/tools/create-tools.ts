import { defineTool } from "@flue/runtime";
import * as v from "valibot";
import type { AgentRole } from "../gitlab/labels.ts";
import { isToolAllowed } from "./acl.ts";
import { createSetStatusTool } from "./set-status.ts";
import {
  type ToolContext,
  type ToolName,
  ToolNotAllowedError,
} from "./types.ts";

export function createToolsForRole(role: AgentRole, ctx: ToolContext) {
  const tools = [];

  if (isToolAllowed(role, "mr.setStatus")) {
    tools.push(createSetStatusTool(role, ctx));
  }

  if (isToolAllowed(role, "mr.comment")) {
    tools.push(
      defineTool({
        name: "mr_comment",
        description: "Post a comment on the merge request.",
        input: v.object({ body: v.string() }),
        run({ data }) {
          return {
            output: { posted: true, body: data.body, mrIid: ctx.mrIid },
          };
        },
      }),
    );
  }

  // openDraft / pushBranch / splitToPlans: stubs until later tasks wire GitLab
  for (
    const [tool, name, description] of [
      [
        "mr.openDraft",
        "mr_open_draft",
        "Open a draft merge request for a plan/spec.",
      ],
      [
        "spec.splitToPlans",
        "spec_split_to_plans",
        "Split a ready spec into milestones/epics/tasks on main.",
      ],
      [
        "git.pushBranch",
        "git_push_branch",
        "Push commits on the current task branch.",
      ],
    ] as const
  ) {
    if (!isToolAllowed(role, tool as ToolName)) continue;
    tools.push(
      defineTool({
        name,
        description,
        input: v.object({}),
        run() {
          return { output: { ok: true, tool } };
        },
      }),
    );
  }

  return tools;
}

export function assertToolAllowed(role: AgentRole, tool: ToolName): void {
  if (!isToolAllowed(role, tool)) {
    throw new ToolNotAllowedError(role, tool);
  }
}
