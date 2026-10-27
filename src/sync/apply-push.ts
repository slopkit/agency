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
  /**
   * Current state of the target. Optional: without it every file is written,
   * which is what the CLI smoke path does. With it, an unchanged file is
   * skipped — the difference between one `PUT` per plan per push and none.
   */
  getMergeRequest?: (
    iid: number,
  ) => Promise<{ description?: string | null; title?: string }>;
  getIssue?: (
    iid: number,
  ) => Promise<{ description?: string | null; title?: string }>;
};

export type ApplyPushUpdate = {
  path: string;
  kind: "mr" | "issue";
  iid: number;
};

export type ApplyPushResult = {
  updated: ApplyPushUpdate[];
  /** Files with no iid to write to. */
  skipped: string[];
  /** Files whose remote text already matched, so nothing was written. */
  unchanged: string[];
};

function descriptionBody(item: SyncPushItem): Record<string, unknown> {
  const body: Record<string, unknown> = { description: item.body };
  if (typeof item.frontmatter.title === "string" && item.frontmatter.title) {
    body.title = item.frontmatter.title;
  }
  return body;
}

function sameText(
  current: { description?: string | null; title?: string },
  next: Record<string, unknown>,
): boolean {
  if ((current.description ?? "") !== String(next.description ?? "")) {
    return false;
  }
  if (typeof next.title === "string" && (current.title ?? "") !== next.title) {
    return false;
  }
  return true;
}

/**
 * Upsert existing GitLab issues/MRs from collected .slopkit markdown.
 * Does not create new issues or MRs.
 *
 * Writing `mr_iid` into a plan makes that file eligible here for the first
 * time, so every plan MR would otherwise take a description rewrite on every
 * push — 35 of them, for no change, and each one lands in the MR's audit trail.
 * Reading the remote first turns that into one GET and no write.
 */
export async function applyPushSync(
  items: SyncPushItem[],
  gitlab: ApplyPushGitlab,
): Promise<ApplyPushResult> {
  const updated: ApplyPushUpdate[] = [];
  const skipped: string[] = [];
  const unchanged: string[] = [];
  for (const item of items) {
    const mrIid = item.frontmatter.mr_iid;
    const issueIid = item.frontmatter.gitlab_iid;
    const payload = descriptionBody(item);
    let touched = false;
    if (typeof mrIid === "number" && mrIid > 0) {
      const current = gitlab.getMergeRequest
        ? await gitlab.getMergeRequest(mrIid)
        : null;
      if (current && sameText(current, payload)) {
        unchanged.push(item.path);
        touched = true;
      } else {
        await gitlab.updateMergeRequest(mrIid, payload);
        updated.push({ path: item.path, kind: "mr", iid: mrIid });
        touched = true;
      }
    }
    if (typeof issueIid === "number" && issueIid > 0) {
      const current = gitlab.getIssue ? await gitlab.getIssue(issueIid) : null;
      if (current && sameText(current, payload)) {
        unchanged.push(item.path);
        touched = true;
      } else {
        await gitlab.updateIssue(issueIid, payload);
        updated.push({ path: item.path, kind: "issue", iid: issueIid });
        touched = true;
      }
    }
    if (!touched) skipped.push(item.path);
  }
  return { updated, skipped, unchanged };
}
