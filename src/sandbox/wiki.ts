import type { AgentRole } from "../gitlab/labels.ts";
import {
  memoryConfigFromEnv,
  type MemoryGitlabConfig,
} from "../memory/gitlab-api.ts";
import {
  ensureMemoryRepo,
  type RunGit,
} from "../memory/repo.ts";
import { sandboxLayout } from "./paths.ts";

export type RefreshWikiViewOpts = {
  sandboxDir: string;
  role: AgentRole;
  token: string;
  apiUrl?: string;
  groupPath?: string;
  projectPath?: string;
  fetchFn?: typeof fetch;
  runGit?: RunGit;
  /** Override config (tests). When set, token/apiUrl/groupPath are ignored. */
  cfg?: MemoryGitlabConfig;
};

/**
 * Clone/pull the group memory wiki into `sandboxDir/wiki/`.
 * Best-effort helper for the worker — callers should catch and warn.
 */
export async function refreshWikiView(
  opts: RefreshWikiViewOpts,
): Promise<{ dir: string }> {
  const cfg = opts.cfg ?? buildCfg(opts);
  if (!cfg) {
    throw new Error(
      "refreshWikiView: need token + groupPath (KIT_MEMORY_GROUP / CI_PROJECT_NAMESPACE)",
    );
  }
  const wiki = sandboxLayout(opts.sandboxDir).wiki;
  const repo = await ensureMemoryRepo({
    cfg,
    role: opts.role,
    checkoutDir: wiki,
    fetchFn: opts.fetchFn,
    runGit: opts.runGit,
  });
  return { dir: repo.dir };
}

function buildCfg(opts: RefreshWikiViewOpts): MemoryGitlabConfig | null {
  if (opts.groupPath) {
    const apiUrl = opts.apiUrl ||
      `https://${process.env.GITLAB_HOST || "gitlab.techtailors.net"}/api/v4`;
    return {
      apiUrl,
      token: opts.token,
      groupPath: opts.groupPath,
      projectPath: opts.projectPath ||
        process.env.KIT_MEMORY_PROJECT ||
        "kit-memory",
    };
  }
  const fromEnv = memoryConfigFromEnv({
    ...process.env,
    GITLAB_TOKEN: opts.token || process.env.GITLAB_TOKEN,
    CI_API_V4_URL: opts.apiUrl || process.env.CI_API_V4_URL,
  });
  return fromEnv;
}
