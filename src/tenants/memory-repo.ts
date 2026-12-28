/**
 * Whether a GitHub connection's sessions get memory.
 *
 * Memory on GitHub is `<org>/agency-memory`. The App cannot create a repo (it
 * has no Administration permission), so the person who installed it runs
 * `npm run memory:init -- <org>` once (`src/cli/memory-init.ts`). Until then
 * the relay names no memory group, and the sessions mount no memory tools
 * instead of failing every `memory_*` call on every wake.
 *
 * The answer is cached per org: an hour when the repo is there, five minutes
 * when it is not, so a repo created by hand is picked up soon after.
 */
import { errorMessage } from "../errors.ts";
import { GITHUB_MEMORY_REPO } from "../memory/backend.ts";
import { getGitHubMemoryRepo, memoryInitCommand } from "../memory/github-api.ts";
import type { ForgeConnection } from "./types.ts";

const FOUND_TTL_MS = 60 * 60_000;
const MISSING_TTL_MS = 5 * 60_000;

const cache = new Map<string, { exists: boolean; at: number }>();

/** Forget every answer (tests). */
export function resetMemoryRepoCache(): void {
  cache.clear();
}

/** The org whose memory repo holds `repo`'s memory: the connection's, else the repo's owner. */
export function githubMemoryOrg(
  connection: Pick<ForgeConnection, "memoryNamespace">,
  repo: string | undefined,
): string {
  const named = connection.memoryNamespace?.trim();
  if (named) return named;
  const owner = (repo ?? "").split("/")[0]?.trim() ?? "";
  // `/repositories/<id>` paths carry no owner.
  return /^\d+$/.test(owner) ? "" : owner;
}

/**
 * The org to put in `KIT_MEMORY_GROUP`, or "" when its memory repo does not
 * exist or cannot be read with `token`. A failed lookup counts as missing.
 */
export async function githubMemoryGroup(opts: {
  connection: Pick<ForgeConnection, "memoryNamespace" | "apiUrl" | "id">;
  repo: string | undefined;
  token: string | null | undefined;
  fetchFn?: typeof fetch;
  now?: () => number;
}): Promise<string> {
  const org = githubMemoryOrg(opts.connection, opts.repo);
  if (!org || !opts.token) return "";
  const now = (opts.now ?? Date.now)();
  const apiUrl = opts.connection.apiUrl.replace(/\/+$/, "");
  const key = `${apiUrl}|${org.toLowerCase()}`;
  const hit = cache.get(key);
  if (hit && now - hit.at < (hit.exists ? FOUND_TTL_MS : MISSING_TTL_MS)) {
    return hit.exists ? org : "";
  }
  let exists = false;
  try {
    exists = Boolean(
      await getGitHubMemoryRepo(
        { apiUrl, token: opts.token, groupPath: org, projectPath: GITHUB_MEMORY_REPO },
        opts.fetchFn,
      ),
    );
  } catch (err) {
    console.error(
      `relay: connection ${opts.connection.id}: memory repo lookup for ${org} failed: ${errorMessage(err)}`,
    );
  }
  if (!exists && !hit) {
    console.log(
      `relay: connection ${opts.connection.id}: no memory for ${org}: ` +
        `${org}/${GITHUB_MEMORY_REPO} is missing or not shared with the App; ` +
        `create it with \`${memoryInitCommand(org)}\``,
    );
  }
  cache.set(key, { exists, at: now });
  return exists ? org : "";
}
