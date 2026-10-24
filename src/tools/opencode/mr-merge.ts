import { tool } from "@opencode-ai/plugin";
import { merge } from "@slopkit/agency/tools/core/gitlab-actions.ts";
import { noStep } from "@slopkit/agency/tools/step.ts";
import { jsonResult, operatorContext } from "@slopkit/agency/tools/opencode/shared.ts";
import {
  MERGE_DESCRIPTION,
  MR_IID_ARG_DESCRIPTION,
} from "@slopkit/agency/tools/metadata.ts";

export default tool({
  description: MERGE_DESCRIPTION,
  args: {
    mrIid: tool.schema
      .number()
      .optional()
      .describe(MR_IID_ARG_DESCRIPTION),
  },
  async execute(args) {
    const out = await merge(
      operatorContext(),
      args.mrIid !== undefined ? { mrIid: args.mrIid } : {},
      noStep,
    );
    return jsonResult(out);
  },
});
