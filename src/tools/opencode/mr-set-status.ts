import { tool } from "@opencode-ai/plugin";
import { STATUS } from "@slopkit/agency/gitlab/labels.ts";
import {
  allStatusTargets,
  OPERATOR_SET_STATUS_DESCRIPTION,
  setStatusAny,
} from "@slopkit/agency/tools/core/set-status.ts";
import { noStep } from "@slopkit/agency/tools/step.ts";
import { jsonResult, operatorContext } from "@slopkit/agency/tools/opencode/shared.ts";

const targets = allStatusTargets();

export default tool({
  description: OPERATOR_SET_STATUS_DESCRIPTION,
  args: {
    to: tool.schema
      .enum(targets as [string, ...string[]])
      .describe(
        `Status label to apply: ${
          Object.values(STATUS).join(", ")
        }.`,
      ),
  },
  async execute(args) {
    const out = await setStatusAny(
      operatorContext(),
      { to: args.to as (typeof targets)[number] },
      noStep,
    );
    return jsonResult(out);
  },
});
