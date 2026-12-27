import { tool } from "@opencode-ai/plugin";
import { restartJob } from "@slopkit/agency/tools/core/restart-job.ts";
import { noStep } from "@slopkit/agency/tools/step.ts";
import { jsonResult, operatorContext } from "@slopkit/agency/tools/opencode/shared.ts";
import {
  RESTART_JOB_ARG_DESCRIPTION,
  RESTART_JOB_DESCRIPTION,
  RESTART_REASON_ARG_DESCRIPTION,
} from "@slopkit/agency/tools/metadata.ts";

export default tool({
  description: RESTART_JOB_DESCRIPTION,
  args: {
    job: tool.schema.string().describe(RESTART_JOB_ARG_DESCRIPTION),
    reason: tool.schema.string().describe(RESTART_REASON_ARG_DESCRIPTION),
  },
  async execute(args) {
    return jsonResult(await restartJob(operatorContext(), args, noStep));
  },
});
