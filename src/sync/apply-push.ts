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

function descriptionBody(item: SyncPushItem): Record<string, unknown> {
  const body: Record<string, unknown> = { description: item.body };
  if (typeof item.frontmatter.title === "string" && item.frontmatter.title) {
    body.title = item.frontmatter.title;
  }
  return body;
}

/**
 * The body to write, with the owned blocks the remote already carries.
 *
 * A mirror write replaces the whole description, and the description also holds
 * the planning block, the execution block and the relay's session index. Only a
 * read failure leaves nothing to carry, and that path already writes blind.
 */
function mrDescriptionBody(
  body: Record<string, unknown>,
  current: { description?: string | null } | null,
): Record<string, unknown> {
  if (!current) return body;
  return {
    ...body,
    description: carryOwnedBlocks(
      typeof body.description === "string" ? body.description : "",
      current.description,
    ),
  };
}

/**
 * Whether the remote already says what this file authored.
 *
 * `ignoreOwnedBlocks` is for merge requests, whose description carries blocks
 * the file never wrote: without it a relay-written session line makes every
 * plan push look like a change, and each rewrite would take the line with it.
 */
function sameText(
  current: { description?: string | null; title?: string },
  next: Record<string, unknown>,
  ignoreOwnedBlocks = false,
): boolean {
  const describe = (value: unknown) => {
    const text = String(value ?? "");
    return ignoreOwnedBlocks ? bodyWithoutOwnedBlocks(text) : text;
  };
  if (describe(current.description) !== describe(next.description)) {
    return false;
  }
  if (typeof next.title === "string" && (current.title ?? "") !== next.title) {
    return false;
  }
  return true;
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
    let current: { description?: string | null; title?: string } | null = null;
    if (gitlab.getMergeRequest) {
      try {
        current = await gitlab.getMergeRequest(mrIid);
      } catch (error) {
        console.warn(
          `push sync: could not read MR !${mrIid} for ${item.path}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    if (current && sameText(current, payload, true)) {
      result.unchanged.push(item.path);
    } else {
      await gitlab.updateMergeRequest(
        mrIid,
        mrDescriptionBody(payload, current),
      );
      result.updated.push({ path: item.path, kind: "mr", iid: mrIid });
    }
    touched = true;
  }

  if (typeof issueIid === "number" && issueIid > 0) {
    let current: { description?: string | null; title?: string } | null = null;
    if (gitlab.getIssue) {
      try {
        current = await gitlab.getIssue(issueIid);
      } catch (error) {
        console.warn(
          `push sync: could not read issue #${issueIid} for ${item.path}: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    if (current && sameText(current, payload)) {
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
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return result;
}
