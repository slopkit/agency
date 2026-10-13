/**
 * Shared bits for the OpenCode adapters.
 *
 * The operator is not a Flue role: its tools reach it through the layer's
 * `tools.<name>.source` entries, not `createToolsForRole`. One adapter per tool
 * in the `operator` row of `src/tools/acl.ts`; the set must match that row
 * exactly (asserted in `src/tools/opencode/adapters.test.ts`).
 *
 * Nothing in this directory may reach `@flue/runtime` through its import graph.
 */
import { toolContextFromEnv } from "@slopkit/agency/tools/context.ts";

/** The operator's ToolContext, built from the session env. */
export function operatorContext() {
  return toolContextFromEnv("operator");
}

/** OpenCode tools return a string (or a structured result with `output`). */
export function jsonResult(value: unknown): string {
  return JSON.stringify(value);
}
