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
  const { items } = await collectPushItemsFromRepo({ ...gitlab, ref: sha });
  return applyPushSync(items, gitlab);
}
