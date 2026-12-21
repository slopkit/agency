/**
 * The forwards a session needs for the memory layer's `ask` (rig
 * `layers/memory-services/ask.mjs`), which creates and prompts a shared memory-ask
 * session on the rig runtime.
 *
 * Only a session on the layer backend runs the memory layer's services, so
 * only one created with `KIT_MEMORY_BACKEND=layer` gets them:
 *
 *   - `MEM_ASK_TOKEN` — a rig JWT limited to `session:create` and `acp` on the
 *     memory-ask agent (`rig token mint --scope session:create --scope acp
 *     --agent memory-ask`), its bag holding the agent's model key. Never the
 *     runtime's administrative token: with this one a session can start and
 *     prompt memory-ask sessions and nothing else. Every session gets the same
 *     token, which is what lets them share one memory-ask session.
 *   - `MEM_ASK_RUNTIME_URL` — the runtime to create it on: the relay's own
 *     `MEM_ASK_RUNTIME_URL`, else its `RIG_RUNTIME_URL`.
 *
 * Without the token nothing is forwarded, and `ask` answers that it is not
 * configured. Blank values are not forwarded.
 */
export function memoryAskCreateEnv(
  memoryEnv: Record<string, string>,
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> {
  if (memoryEnv.KIT_MEMORY_BACKEND !== "layer") return {};
  const token = (env.MEM_ASK_TOKEN ?? "").trim();
  const url = (env.MEM_ASK_RUNTIME_URL ?? "").trim() || (env.RIG_RUNTIME_URL ?? "").trim();
  if (!token || !url) return {};
  return { MEM_ASK_TOKEN: token, MEM_ASK_RUNTIME_URL: url };
}
