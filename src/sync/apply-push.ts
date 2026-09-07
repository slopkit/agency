import type { SyncPushItem } from "./push.ts";

export type ApplyPushGitlab = {
  updateMergeRequest: (
    iid: number,
    body: Record<string, unknown>,
  ) => Promise<unknown>;
  updateIssue: (
    iid: number,
    body: Record<string, unknown>,
  ) => Promise<unknown>;
};

export type ApplyPushUpdate = {
  path: string;
  kind: "mr" | "issue";
  iid: number;
};

export type ApplyPushResult = {
  updated: ApplyPushUpdate[];
  skipped: string[];
};

function descriptionBody(item: SyncPushItem): Record<string, unknown> {
  const body: Record<string, unknown> = { description: item.body };
  if (typeof item.frontmatter.title === "string" && item.frontmatter.title) {
    body.title = item.frontmatter.title;
  }
  return body;
}

/**
 * Upsert existing GitLab issues/MRs from collected .slopkit markdown.
 * Does not create new issues or MRs.
 */
export async function applyPushSync(
  items: SyncPushItem[],
  gitlab: ApplyPushGitlab,
): Promise<ApplyPushResult> {
  const updated: ApplyPushUpdate[] = [];
  const skipped: string[] = [];
  for (const item of items) {
    const mrIid = item.frontmatter.mr_iid;
    const issueIid = item.frontmatter.gitlab_iid;
    let touched = false;
    const payload = descriptionBody(item);
    if (typeof mrIid === "number" && mrIid > 0) {
      await gitlab.updateMergeRequest(mrIid, payload);
      updated.push({ path: item.path, kind: "mr", iid: mrIid });
      touched = true;
    }
    if (typeof issueIid === "number" && issueIid > 0) {
      await gitlab.updateIssue(issueIid, payload);
      updated.push({ path: item.path, kind: "issue", iid: issueIid });
      touched = true;
    }
    if (!touched) skipped.push(item.path);
  }
  return { updated, skipped };
}
