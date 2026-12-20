import { tool } from "@opencode-ai/plugin";
import { operatorMemoryAsk } from "@slopkit/agency/memory/operator-layer.ts";
import { MEMORY_ASK_DESCRIPTION } from "@slopkit/agency/tools/metadata.ts";

export default tool({
  description: MEMORY_ASK_DESCRIPTION,
  args: {
    question: tool.schema.string(),
  },
  execute(args) {
    return operatorMemoryAsk(args.question);
  },
});
