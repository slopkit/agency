import { tool } from "@opencode-ai/plugin";
import { openDraft } from "@slopkit/agency/tools/core/gitlab-actions.ts";
import { noStep } from "@slopkit/agency/tools/step.ts";
import { jsonResult, operatorContext } from "@slopkit/agency/tools/opencode/shared.ts";
import {
  OPEN_DRAFT_DESCRIPTION,
  OPEN_DRAFT_KINDS,
  PATHS_ARG_DESCRIPTION,
  PLAN_PATH_ARG_DESCRIPTION,
} from "@slopkit/agency/tools/metadata.ts";

export default tool({
  description: OPEN_DRAFT_DESCRIPTION,
  args: {
    kind: tool.schema.enum([...OPEN_DRAFT_KINDS]),
    slug: tool.schema.string(),
    title: tool.schema.string(),
    planPath: tool.schema
      .string()
      .optional()
      .describe(PLAN_PATH_ARG_DESCRIPTION),
    paths: tool.schema
      .array(tool.schema.string())
      .optional()
      .describe(PATHS_ARG_DESCRIPTION),
    sourceBranch: tool.schema.string().optional(),
    description: tool.schema.string().optional(),
    preview: tool.schema.boolean().optional(),
  },
  async execute(args) {
    const out = await openDraft(operatorContext(), args, noStep);
    return jsonResult(out);
  },
});
