/**
 * Core-side ACL enforcement.
 *
 * The Flue path also gates in `create-tools.ts`, but the OpenCode adapters call
 * these bodies directly, so the check has to live with the body — otherwise the
 * operator's `src/tools/acl.ts` row would be documentation rather than a gate.
 */
import { isToolAllowed } from "../acl.ts";
import type { ToolContext, ToolName } from "../types.ts";
import { ToolNotAllowedError } from "../types.ts";

export function assertAllowed(ctx: ToolContext, tool: ToolName): void {
  if (!isToolAllowed(ctx.role, tool)) {
    throw new ToolNotAllowedError(ctx.role, tool);
  }
}
