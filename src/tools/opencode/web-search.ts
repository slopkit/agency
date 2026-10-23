import { tool } from "@opencode-ai/plugin";
import { webSearch } from "@slopkit/agency/tools/core/web-search.ts";
import { jsonResult, operatorContext } from "@slopkit/agency/tools/opencode/shared.ts";
import { WEB_SEARCH_DESCRIPTION } from "@slopkit/agency/tools/metadata.ts";

export default tool({
  description: WEB_SEARCH_DESCRIPTION,
  args: {
    query: tool.schema.string(),
    count: tool.schema.number().optional(),
  },
  async execute(args) {
    const out = await webSearch(operatorContext(), args);
    return jsonResult(out);
  },
});
