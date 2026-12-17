import { errorMessage } from "../errors.ts";
import { undraftTitle } from "../gitlab/client.ts";
import {
  bodyWithoutOwnedBlocks,
  carryOwnedBlocks,
} from "../tools/core/description.ts";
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
   *
   * `draft` is the target's own draft flag; an absent value counts as not
   * draft. A merge request write preserves it through the title prefix.
   */
  getMergeRequest?: (
    iid: number,
  ) => Promise<{
    description?: string | null;
    title?: string;
    draft?: boolean;
  }>;
  getIssue?: (
    iid: number,
  ) => Promise<{ description?: string | null; title?: string }>;
};

export type ApplyPushUpdate = {
  path: string;
  kind: "mr" | "issue";
  iid: number;
};

export type ApplyPushFailure = { path: string; message: string };

export type ApplyPushResult = {
  updated: ApplyPushUpdate[];
  /** Files with no iid to write to. */
  skipped: string[];
  /** Files whose remote text already matched, so nothing was written. */
  unchanged: string[];
  /**
   * Files GitLab refused. One unreadable MR must not stop the other thirty-five
   * from syncing, so a failure is recorded and the loop continues.
   */
  failed: ApplyPushFailure[];
};

type RemoteMergeRequest = {
  description?: string | null;
  title?: string;
  draft?: boolean;
};

type RemoteIssue = { description?: string | null; title?: string };

function descriptionBody(item: SyncPushItem): Record<string, unknown> {
  const body: Record<string, unknown> = { description: item.body };
  if (typeof item.frontmatter.title === "string" && item.frontmatter.title) {
    body.title = item.frontmatter.title;
  }
  return body;
}

function descriptionMatches(
  current: { description?: string | null },
  next: Record<string, unknown>,
  ignoreOwnedBlocks = false,
): boolean {
  const describe = (value: unknown) => {
    const text = String(value ?? "");
    return ignoreOwnedBlocks ? bodyWithoutOwnedBlocks(text) : text;
  };
  return describe(current.description) === describe(next.description);
}

/**
 * Whether an issue already says what this file authored.
 *
 * Issues have no draft state, so their titles compare exactly: a title such as
 * `Draft: notes` is ordinary text.
 */
function sameIssueText(
  current: RemoteIssue,
  next: Record<string, unknown>,
): boolean {
  if (!descriptionMatches(current, next)) return false;
  if (typeof next.title === "string" && (current.title ?? "") !== next.title) {
    return false;
  }
  return true;
}

/**
 * The body for a merge request write, or null when the remote already matches.
 *
 * Draft state lives in GitLab's title prefix, so a read whose title matches
 * the authored title after stripping that prefix is a description-only change
 * and sends no `title` at all — rewriting the title is what undrafts the merge
 * request. A changed title carries the remote's draft state instead: `Draft:`
 * when the remote is draft, the plain title when it is not, with any prefix
 * the mirror itself carries stripped first so one is never doubled.
 *
 * A description replaces the whole remote body, so the owned blocks the file
 * never wrote — planning, execution, session index — are carried through.
 */
function mergeRequestWrite(
  current: RemoteMergeRequest,
  next: Record<string, unknown>,
): Record<string, unknown> | null {
  const authoredTitle =
    typeof next.title === "string" && next.title ? next.title : null;
  const stripped = authoredTitle === null ? null : undraftTitle(authoredTitle);
  const titlesMatch =
    stripped === null || undraftTitle(current.title ?? "") === stripped;
  if (titlesMatch && descriptionMatches(current, next, true)) return null;

  const body: Record<string, unknown> = {
    ...next,
    description: carryOwnedBlocks(
      typeof next.description === "string" ? next.description : "",
      current.description,
    ),
  };
  if (titlesMatch) {
    delete body.title;
  } else {
    const title = stripped ?? "";
    body.title = current.draft ? `Draft: ${title}` : title;
  }
  return body;
}

async function syncOne(
  item: SyncPushItem,
  gitlab: ApplyPushGitlab,
  result: ApplyPushResult,
): Promise<void> {
  const mrIid = item.frontmatter.mr_iid;
  const issueIid = item.frontmatter.gitlab_iid;
  const payload = descriptionBody(item);
  let touched = false;

  if (typeof mrIid === "number" && mrIid > 0) {
    // A failed read must not swallow the write: we cannot prove the remote
    // matches, and the previous behaviour was to write unconditionally.
    let current: RemoteMergeRequest | null = null;
    if (gitlab.getMergeRequest) {
      try {
        current = await gitlab.getMergeRequest(mrIid);
      } catch (error) {
        console.warn(
          `push sync: could not read MR !${mrIid} for ${item.path}: ${
            errorMessage(error)
          }`,
        );
      }
    }
    if (!current) {
      // No read means no draft state to preserve and no owned blocks to
      // carry: the blind write goes out as it always has, title included.
      await gitlab.updateMergeRequest(mrIid, payload);
      result.updated.push({ path: item.path, kind: "mr", iid: mrIid });
    } else {
      const body = mergeRequestWrite(current, payload);
      if (!body) {
        result.unchanged.push(item.path);
      } else {
        await gitlab.updateMergeRequest(mrIid, body);
        result.updated.push({ path: item.path, kind: "mr", iid: mrIid });
      }
    }
    touched = true;
  }

  if (typeof issueIid === "number" && issueIid > 0) {
    let current: RemoteIssue | null = null;
    if (gitlab.getIssue) {
      try {
        current = await gitlab.getIssue(issueIid);
      } catch (error) {
        console.warn(
          `push sync: could not read issue #${issueIid} for ${item.path}: ${
            errorMessage(error)
          }`,
        );
      }
    }
    if (current && sameIssueText(current, payload)) {
      result.unchanged.push(item.path);
    } else {
      await gitlab.updateIssue(issueIid, payload);
      result.updated.push({ path: item.path, kind: "issue", iid: issueIid });
    }
    touched = true;
  }

  if (!touched) result.skipped.push(item.path);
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
  const result: ApplyPushResult = {
    updated: [],
    skipped: [],
    unchanged: [],
    failed: [],
  };
  for (const item of items) {
    try {
      await syncOne(item, gitlab, result);
    } catch (error) {
      result.failed.push({
        path: item.path,
        message: errorMessage(error),
      });
    }
  }
  return result;
}
