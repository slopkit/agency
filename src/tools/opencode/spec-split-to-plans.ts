import { tool } from "@opencode-ai/plugin";
import { splitToPlans } from "@slopkit/agency/tools/core/gitlab-actions.ts";
import { noStep } from "@slopkit/agency/tools/step.ts";
import { jsonResult, operatorContext } from "@slopkit/agency/tools/opencode/shared.ts";
import {
  PLAN_ITEM_KINDS,
  SPLIT_TO_PLANS_DESCRIPTION,
} from "@slopkit/agency/tools/metadata.ts";

export default tool({
  description: SPLIT_TO_PLANS_DESCRIPTION,
  args: {
    items: tool.schema.array(
      tool.schema.object({
        kind: tool.schema.enum([...PLAN_ITEM_KINDS]),
        slug: tool.schema.string(),
        title: tool.schema.string(),
        body: tool.schema.string(),
        parentSlug: tool.schema.string().optional(),
      }),
    ),
    specSlug: tool.schema.string().optional(),
    sourceMrIid: tool.schema.number().optional(),
  },
  async execute(args) {
    const out = await splitToPlans(
      operatorContext(),
      {
        items: args.items,
        ...(args.specSlug !== undefined ? { specSlug: args.specSlug } : {}),
        ...(args.sourceMrIid !== undefined
          ? { sourceMrIid: args.sourceMrIid }
          : {}),
      },
      noStep,
    );
    return jsonResult(out);
  },
});
