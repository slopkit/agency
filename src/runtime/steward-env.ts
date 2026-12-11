import { roleCreateEnv } from "./role-env.ts";

/**
 * Create-time env for the steward session.
 *
 * The steward needs the three forwards every daily role needs — its PAT, the
 * memory group, the instance host — plus the brave-search key its `web_search`
 * tool reads. See `roleCreateEnv` for why each forward is sent rather than
 * inherited from the runtime.
 */
export function stewardCreateEnv(
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> | undefined {
  return roleCreateEnv({
    role: "steward",
    token: env.KIT_TOKEN_STEWARD,
    env,
    emptyAnswer: "group-and-host",
    extra: { BRAVE_API_KEY: env.BRAVE_API_KEY },
  });
}
