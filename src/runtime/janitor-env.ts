import { roleCreateEnv } from "./role-env.ts";

/**
 * Create-time env for a janitor survey session.
 *
 * The janitor needs the three forwards every daily role needs — its PAT, the
 * memory group, the instance host — plus the pipeline's commit: a survey has no
 * MR, so `mr_comment` needs a commit to fall back to. See `roleCreateEnv` for
 * why each forward is sent rather than inherited from the runtime.
 */
export function janitorCreateEnv(
  env: NodeJS.ProcessEnv = process.env,
  /** The surveyed project, when `env` is not its pipeline's (the relay's sweep). */
  opts: { projectPath?: string } = {},
): Record<string, string> | undefined {
  return roleCreateEnv({
    role: "janitor",
    ...(opts.projectPath ? { projectPath: opts.projectPath } : {}),
    token: env.KIT_TOKEN_JANITOR,
    env,
    emptyAnswer: "group-and-host",
    extra: { KIT_COMMIT_SHA: env.KIT_COMMIT_SHA || env.CI_COMMIT_SHA },
  });
}
