import { tool } from "@opencode-ai/plugin";
import { STATUS } from "@slopkit/agency/gitlab/labels";
import {
  allStatusTargets,
  OPERATOR_SET_STATUS_DESCRIPTION,
  setStatusAny,
} from "@slopkit/agency/tools/core/set-status";
import { noStep } from "@slopkit/agency/tools/step";
import { jsonResult, operatorContext } from "./shared.ts";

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
