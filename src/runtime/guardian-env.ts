import { roleCreateEnv } from "./role-env.ts";

/**
 * Create-time env for a daily guardian session.
 *
 * The guardian needs the three forwards every daily role needs — its PAT, the
 * memory group, the instance host — plus the scheduled pipeline's commit: a
 * daily run has no MR, so `mr_comment` needs a commit to fall back to, and
 * without it the guardian's only channel is the wiki. See `roleCreateEnv` for
 * why each forward is sent rather than inherited from the runtime.
 */
export function guardianCreateEnv(
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> | undefined {
  return roleCreateEnv({
    role: "guardian",
    token: env.KIT_TOKEN_GUARDIAN,
    env,
    emptyAnswer: "group-and-host",
    extra: { KIT_COMMIT_SHA: env.KIT_COMMIT_SHA || env.CI_COMMIT_SHA },
  });
}
