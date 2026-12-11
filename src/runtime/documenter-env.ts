import { roleCreateEnv } from "./role-env.ts";

/**
 * Create-time env for a documentation sweep session.
 *
 * Same three forwards as every daily role — the role PAT, the memory group, the
 * instance host. No commit SHA: unlike a survey, the sweep opens merge requests
 * and has no commit to fall back to.
 */
export function documenterCreateEnv(
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> | undefined {
  return roleCreateEnv({
    role: "documenter",
    token: env.KIT_TOKEN_DOCUMENTER,
    env,
    emptyAnswer: "group-and-host",
  });
}
