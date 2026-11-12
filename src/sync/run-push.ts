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

async function collectWithRetry(
  repo: CollectRemoteRepo,
  sha: string,
): Promise<{ items: Awaited<ReturnType<typeof collectPushItemsFromRepo>>["items"] }> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= COLLECT_ATTEMPTS; attempt++) {
    try {
      return await collectPushItemsFromRepo({
        ref: sha,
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

/** Walk a git ref and upsert GitLab issues/MRs that already have iids. */
export async function runPushSync(
  sha: string,
  gitlab: CollectRemoteRepo & ApplyPushGitlab,
): Promise<ApplyPushResult> {
  const { items } = await collectWithRetry(gitlab, sha);
  return applyPushSync(items, gitlab);
}
