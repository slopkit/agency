import { errorMessage } from "../errors.ts";
import {
  applyPushSync,
  type ApplyPushGitlab,
  type ApplyPushResult,
} from "./apply-push.ts";
import {
  collectPushItemsFromRepo,
  type CollectRemoteRepo,
} from "./collect-remote.ts";
import { isMirrorPath } from "./paths.ts";

/**
 * GitLab answers a read with 401 or a 5xx now and then — two pushes landing in
 * the same second, a token cache turning over — and the collection is a handful
 * of idempotent reads, so retrying costs one request instead of a red pipeline.
 * A genuinely wrong token fails all three attempts and still surfaces.
 */
const COLLECT_ATTEMPTS = 3;

async function delay(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export type PushComparison = {
  paths: string[];
  truncated?: boolean;
  truncationReason?: string;
};

export type RunPushGitlab = CollectRemoteRepo & ApplyPushGitlab & {
  compareChanges: (from: string, to: string) => Promise<PushComparison>;
};

export type RunPushSyncOptions = {
  /** The ref's previous SHA from the push event; absent means unresolved. */
  previousSha?: string | null;
};

function emptyResult(): ApplyPushResult {
  return {
    updated: [],
    skipped: [],
    unchanged: [],
    duplicates: [],
    closed: [],
    failed: [],
  };
}

function unresolvedResult(reason: string): ApplyPushResult {
  return { ...emptyResult(), unresolvedRange: reason };
}

async function collectWithRetry(
  repo: CollectRemoteRepo,
  sha: string,
  changedPaths: readonly string[],
): Promise<{ items: Awaited<ReturnType<typeof collectPushItemsFromRepo>>["items"] }> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= COLLECT_ATTEMPTS; attempt++) {
    try {
      return await collectPushItemsFromRepo({
        ref: sha,
        changedPaths,
        listTree: (path, ref) => repo.listTree(path, ref),
        getFile: (filePath, ref) => repo.getFile(filePath, ref),
      });
    } catch (error) {
      lastError = error;
      if (attempt === COLLECT_ATTEMPTS) break;
      const why = errorMessage(error);
      console.warn(
        `push sync: collecting ${sha.slice(0, 8)} failed (attempt ${attempt}/${COLLECT_ATTEMPTS}): ${why}`,
      );
      await delay(150 * attempt);
    }
  }
  throw lastError;
}

/**
 * Walk a git ref and upsert GitLab issues/MRs that already have iids.
 *
 * The write set is the mirror files in the range between `previousSha` and
 * `sha`, resolved from GitLab's compare read. Anything that leaves the range
 * unresolved — no previous SHA, a failed or empty comparison, a truncated one
 * — writes nothing and says why; a push that changed no mirror file returns
 * without walking the mirror tree at all.
 */
export async function runPushSync(
  sha: string | null,
  gitlab: RunPushGitlab,
  opts: RunPushSyncOptions = {},
): Promise<ApplyPushResult> {
  const nextSha = (sha ?? "").trim();
  if (!nextSha) return unresolvedResult("deleted ref");
  const previousSha = (opts.previousSha ?? "").trim();
  if (!previousSha) return unresolvedResult("no previous SHA");

  let comparison: PushComparison;
  try {
    comparison = await gitlab.compareChanges(previousSha, nextSha);
  } catch (error) {
    return unresolvedResult(`comparison failed: ${errorMessage(error)}`);
  }
  if (comparison.truncated) {
    const reason = comparison.truncationReason
      ? `comparison truncated: ${comparison.truncationReason}`
      : "comparison truncated";
    return unresolvedResult(reason);
  }
  if (comparison.paths.length === 0) {
    return unresolvedResult("empty comparison");
  }

  const changedMirrorPaths = comparison.paths.filter(isMirrorPath);
  if (changedMirrorPaths.length === 0) return emptyResult();

  const { items } = await collectWithRetry(gitlab, nextSha, changedMirrorPaths);
  return applyPushSync(items, gitlab);
}
