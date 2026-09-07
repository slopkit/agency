import { applyPushSync, type ApplyPushGitlab, type ApplyPushResult } from "./apply-push.ts";
import {
  collectPushItemsFromRepo,
  type CollectRemoteRepo,
} from "./collect-remote.ts";

/** Walk a git ref and upsert GitLab issues/MRs that already have iids. */
export async function runPushSync(
  sha: string,
  gitlab: CollectRemoteRepo & ApplyPushGitlab,
): Promise<ApplyPushResult> {
  const { items } = await collectPushItemsFromRepo({
    ref: sha,
    listTree: (path, ref) => gitlab.listTree(path, ref),
    getFile: (filePath, ref) => gitlab.getFile(filePath, ref),
  });
  return applyPushSync(items, gitlab);
}
