import type { AgentRole } from "../gitlab/labels.ts";
import { isAgentRole, type KitRole } from "../roles.ts";
import { builtinMemoryOnForge, memoryLayerFromEnv } from "../memory/backend.ts";
import { createMemoryTools } from "../memory/tools.ts";
import { isToolAllowed } from "./acl.ts";
import { createAnnounceTool } from "./announce.ts";
import type { StartNoteLatch } from "./core/announce.ts";
import {
  createAskHumanTool,
  createCommentTool,
  createMergeTool,
  createOpenDraftTool,
  createPushBranchTool,
  createRestartJobTool,
  createRetypeTool,
  createSplitToPlansTool,
  createUpdateDescriptionTool,
} from "./gitlab-actions.ts";
import { createSetStatusTool } from "./set-status.ts";
import { createSessionTranscriptsTool } from "./session-transcripts.ts";
import {
  createTranscriptOutputTool,
  createTranscriptWindowTool,
} from "./transcript-window.ts";
import { createWebSearchTool } from "./web-search.ts";
import { createIndexerWriteTool } from "./indexer-write.ts";
import type { ToolContext } from "./types.ts";
import type { ForgeKind } from "../forge/types.ts";
import { forgeText, forgeToolName } from "../forge/vocabulary.ts";

/** State a role's mount supplies that the tool context cannot. */
export type ToolMountOptions = {
  /**
   * Per-turn announce latch. The start-note tool mounts only with one, because
   * the latch is what keeps a wake to a single note; a role mounted without it
   * (the operator, the steward) has no start-note tool to call.
   */
  startNoteLatch?: StartNoteLatch;
  /**
   * The env the memory backend is read from (`memoryLayerFromEnv`); the
   * process env by default. When the session mounts rig's memory
   * layer's mem service, its `mcp__memory__*` tools replace the built-in ones.
   */
  env?: NodeJS.ProcessEnv;
};

export function createToolsForRole(
  role: KitRole,
  ctx: ToolContext,
  options?: ToolMountOptions,
) {
  const tools = [];
  const bound = { ...ctx, role };

  // Flue-composed roles only: the operator is an OpenCode role (see roles.ts) and
  // gets its tools from layers/agency's `tools.<name>.source` adapters, not here.
  // Keep this gate on isAgentRole so a mistaken mountAgentRuntime("operator") fails
  // loudly instead of mounting a state-machine tool the operator must not have.
  if (isToolAllowed(role, "mr.setStatus") && isAgentRole(role)) {
    tools.push(createSetStatusTool(role as AgentRole, bound));
  }
  if (isToolAllowed(role, "mr.comment")) {
    tools.push(createCommentTool(bound));
  }
  // Mounted only when the session has a turn latch: the latch is what keeps one
  // wake to one start note, so a session without one has no start-note tool
  // rather than a tool that announces on every call.
  if (isToolAllowed(role, "mr.announce") && options?.startNoteLatch) {
    tools.push(createAnnounceTool(bound, options.startNoteLatch));
  }
  if (isToolAllowed(role, "spec.splitToPlans") && isAgentRole(role)) {
    tools.push(createSplitToPlansTool(bound));
  }
  if (isToolAllowed(role, "mr.openDraft")) {
    tools.push(createOpenDraftTool(bound));
  }
  if (isToolAllowed(role, "mr.updateDescription")) {
    tools.push(createUpdateDescriptionTool(bound));
  }
  if (isToolAllowed(role, "git.pushBranch")) {
    tools.push(createPushBranchTool(bound));
  }
  if (isToolAllowed(role, "mr.merge") && isAgentRole(role)) {
    tools.push(createMergeTool(bound));
  }
  if (isToolAllowed(role, "mr.askHuman")) {
    tools.push(createAskHumanTool(bound));
  }
  if (isToolAllowed(role, "mr.restartJob")) {
    tools.push(createRestartJobTool(bound));
  }
  if (isToolAllowed(role, "mr.retype")) {
    tools.push(createRetypeTool(bound));
  }
  if (isToolAllowed(role, "session.transcripts")) {
    tools.push(createSessionTranscriptsTool(bound));
  }
  if (isToolAllowed(role, "session.transcriptWindow")) {
    tools.push(createTranscriptWindowTool(bound));
  }
  if (isToolAllowed(role, "session.transcriptOutput")) {
    tools.push(createTranscriptOutputTool(bound));
  }
  if (isToolAllowed(role, "web.search")) {
    tools.push(createWebSearchTool(bound));
  }
  const env = options?.env ?? process.env;
  const layer = memoryLayerFromEnv(env);
  const builtinMemory = builtinMemoryOnForge(ctx.forge.kind, env);
  // The indexer's one write tool: it runs the page's `verify:` lines before
  // forwarding to the memory backend, and its name is the raw write's own so
  // the memory rule's tool name stays accurate on either backend. It mounts on
  // the same condition as the memory tools it stands in for.
  if (
    role === "indexer" &&
    isToolAllowed(role, "memory.write") &&
    (layer || builtinMemory)
  ) {
    tools.push(createIndexerWriteTool(bound, { env }));
  }
  if (
    isToolAllowed(role, "memory.read") &&
    !layer &&
    builtinMemory
  ) {
    const memoryTools = createMemoryTools(bound);
    tools.push(
      ...(role === "indexer"
        ? memoryTools.filter((tool) => tool.name !== "memory_write")
        : memoryTools),
    );
  }

  return onForge(tools, ctx.forge.kind);
}

/**
 * The tools as a session on `kind` names them: on GitHub `mr_comment` is
 * `pr_comment`, and descriptions say pull request.
 */
function onForge<T extends { name: string; description: string }>(
  tools: T[],
  kind: ForgeKind,
): T[] {
  if (kind === "gitlab") return tools;
  return tools.map((tool) =>
    Object.freeze({
      ...tool,
      name: forgeToolName(tool.name, kind),
      description: forgeText(tool.description, kind),
    }) as T
  );
}

export function createStewardTools(ctx: ToolContext & { role: "steward" }) {
  return createToolsForRole("steward", ctx);
}
