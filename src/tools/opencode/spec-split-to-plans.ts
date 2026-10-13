import { tool } from "@opencode-ai/plugin";
import { splitToPlans } from "@slopkit/agency/tools/core/gitlab-actions.ts";
import { noStep } from "@slopkit/agency/tools/step.ts";
import { jsonResult, operatorContext } from "@slopkit/agency/tools/opencode/shared.ts";

export default tool({
  description:
    "Write milestone/epic/task plan files under `.slopkit/plans/`. Mode=split (merged kit::spec): epics (+ optional milestone files) or one tiny task — never epic+tasks together. Mode=epic-split (merged kit::epic): task items only under that epic. Prefer fewer items; never emit verify-already-done work or per-file fan-out. Writes `.kit-split-mr-{iid}` or `.kit-split-epic-mr-{iid}` marker. Does not open MRs — use mr_open_draft for that.",
  args: {
    items: tool.schema.array(
      tool.schema.object({
        kind: tool.schema.enum(["milestone", "epic", "task"]),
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
