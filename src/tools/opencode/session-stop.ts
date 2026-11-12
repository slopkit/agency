import { tool } from "@opencode-ai/plugin";
import { sessionStop } from "@slopkit/agency/tools/core/session-stop.ts";
import { jsonResult, operatorContext } from "@slopkit/agency/tools/opencode/shared.ts";
import { sessionControlClientFromEnv } from "@slopkit/agency/runtime/session-control.ts";

export default tool({
  description:
    "Stop a Rig agent session by name (or projectId + role). Deleting the session aborts the run and wipes it. Refuses this session and any other operator conversation session. Never writes a status label on another MR and never re-dispatches: a stopped session returns through the next normal label event, from a fresh operator prompt, or from a comment on that MR naming @kit-<role>, which the relay dispatches as an explicit request.",
  args: {
    sessionName: tool.schema.string().optional(),
    projectId: tool.schema.string().optional(),
    mrIid: tool.schema.number().optional(),
    role: tool.schema.string().optional(),
  },
  async execute(args) {
    const out = await sessionStop(
      operatorContext(),
      args,
      sessionControlClientFromEnv(),
    );
    return jsonResult(out);
  },
});
