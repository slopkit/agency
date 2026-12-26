import { relayDsnForSession } from "../tenants/hosted.ts";
import { indexerEnforcementCreateEnv } from "../indexer/enforcement.ts";
import { roleCreateEnv } from "./role-env.ts";

/**
 * Create-time env for an indexer session.
 *
 * The indexer writes only to the memory wiki, so it needs its PAT, the memory
 * group, and the instance host — the three forwards `roleCreateEnv` always
 * sends. It also forwards the scheduled commit so a page can name the tree its
 * claims describe, the transcripts DSN so the window tool can read a session's
 * stream, and the project's check state (`KIT_INDEXER_ENFORCED`), read from
 * `KIT_INDEXER_ENFORCED_PROJECTS` once at create.
 */
export function indexerCreateEnv(
  env: NodeJS.ProcessEnv = process.env,
  opts: { projectPath?: string } = {},
): Record<string, string> | undefined {
  const projectPath = (opts.projectPath ?? "").trim() ||
    env.CI_PROJECT_PATH?.trim() || "";
  return roleCreateEnv({
    role: "indexer",
    ...(projectPath ? { projectPath } : {}),
    token: env.KIT_TOKEN_INDEXER,
    env,
    emptyAnswer: "group-and-host",
    extra: {
      KIT_COMMIT_SHA: env.KIT_COMMIT_SHA || env.CI_COMMIT_SHA,
      FLUE_DATABASE_URL: relayDsnForSession(
        env,
        env.FLUE_DATABASE_URL || env.DATABASE_URL,
      ),
      ...indexerEnforcementCreateEnv(projectPath, env),
    },
  });
}
