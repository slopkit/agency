import { tool } from "@opencode-ai/plugin";
import { DESCRIPTION_SECTIONS, updateDescription } from "@slopkit/agency/tools/core/description.ts";
import { noStep } from "@slopkit/agency/tools/step.ts";
import { jsonResult, operatorContext } from "@slopkit/agency/tools/opencode/shared.ts";
import { UPDATE_DESCRIPTION_DESCRIPTION } from "@slopkit/agency/tools/metadata.ts";

export default tool({
  description: UPDATE_DESCRIPTION_DESCRIPTION,
  args: {
    section: tool.schema.enum([...DESCRIPTION_SECTIONS]),
    markdown: tool.schema
      .string()
      .describe("Markdown for this section; an empty string clears an execution block."),
    mrIid: tool.schema
      .number()
      .optional()
      .describe(
        "A named MR, for a session with no MR context; omit for this session's MR.",
      ),
  },
  async execute(args) {
    const out = await updateDescription(
      operatorContext(),
      {
        section: args.section,
        markdown: args.markdown,
        ...(args.mrIid !== undefined ? { mrIid: args.mrIid } : {}),
      },
      noStep,
    );
    return jsonResult(out);
  },
});
