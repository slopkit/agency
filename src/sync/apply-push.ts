import { errorMessage } from "../errors.ts";
import { undraftTitle } from "../gitlab/client.ts";
import { duplicateClaims, targetKey } from "./ownership.ts";
import type { SyncPushItem } from "./push.ts";

/** What a mirror file writes to its target: never anything else. */
export type MirrorText = { title?: string; description?: string };

/** The forge calls the push sync makes; a `Forge` is one. */
export type ApplyPushForge = {
  updateChange: (number: number, patch: MirrorText) => Promise<unknown>;
  updateIssue: (number: number, patch: MirrorText) => Promise<unknown>;
  /**
   * Current state of the target. The push sync never writes blind: a target
   * that is merged or closed is skipped, and a read that fails or is missing
   * is counted as failed instead of guessing its state.
   *
   * `draft` is the target's own draft flag; an absent value counts as not
   * draft. A merge request write preserves it through the title prefix.
   */
  getChange?: (
    number: number,
  ) => Promise<{
    title?: string;
    draft?: boolean;
    state?: string;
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

export type ApplyPushDuplicate = {
  kind: "mr" | "issue";
  iid: number;
  /** Every mirror file in the pushed tree claiming this target. */
  paths: string[];
};

export type ApplyPushFailure = { path: string; message: string };

export type ApplyPushResult = {
  updated: ApplyPushUpdate[];
  /** Files with no iid to write to. */
  skipped: string[];
  /** Files whose remote text already matched, so nothing was written. */
  unchanged: string[];
  /** Targets claimed by two or more mirror files in the tree. */
  duplicates: ApplyPushDuplicate[];
  /** Merge requests whose state is not open, so they were never written. */
  closed: ApplyPushUpdate[];
  /**
   * Files GitLab refused or could not be read. One unreadable MR must not stop
   * the other thirty-five from syncing, so a failure is recorded and the loop
   * continues.
   */
  failed: ApplyPushFailure[];
  /** Why the changed-path range resolved to nothing, when it could not be read. */
  unresolvedRange?: string;
};

type RemoteMergeRequest = {
  title?: string;
  draft?: boolean;
  state?: string;
};

type RemoteIssue = { description?: string | null; title?: string };

/** The title a file authored, or null when its frontmatter has none. */
function authoredTitle(item: SyncPushItem): string | null {
  const { title } = item.frontmatter;
  return typeof title === "string" && title ? title : null;
}

/** An issue has no diff to show the file in, so it carries the whole text. */
function issueText(item: SyncPushItem): MirrorText {
  const title = authoredTitle(item);
  return { description: item.body, ...(title === null ? {} : { title }) };
}

/**
 * Whether an issue already says what this file authored.
 *
 * Issues have no draft state, so their titles compare exactly: a title such as
 * `Draft: notes` is ordinary text.
 */
function sameIssueText(
  current: RemoteIssue,
  next: MirrorText,
): boolean {
  if ((current.description ?? "") !== (next.description ?? "")) return false;
  if (typeof next.title === "string" && (current.title ?? "") !== next.title) {
    return false;
  }
  return true;
}

/**
 * The body for a merge request write, or null when the remote already matches.
 *
 * Only the title is mirrored. The file itself is in the merge request's diff
 * and linked from its planning block, so a copy in the description would give
 * the reader the whole plan above the summary of it. The description belongs
 * to `mr_update_description`, the relay's session index and people.
 *
 * Draft state lives in GitLab's title prefix, so a remote title that matches
 * after stripping that prefix is left alone: rewriting it is what undrafts the
 * merge request. A changed title carries the remote's draft state instead:
 * `Draft:` when the remote is draft, the plain title when it is not, with any
 * prefix the mirror itself carries stripped first so one is never doubled.
 */
function mergeRequestWrite(
  current: RemoteMergeRequest,
  authored: string | null,
): MirrorText | null {
  if (authored === null) return null;
  const title = undraftTitle(authored);
  if (undraftTitle(current.title ?? "") === title) return null;
  return { title: current.draft ? `Draft: ${title}` : title };
}

async function syncMergeRequest(
  item: SyncPushItem,
  mrIid: number,
  forge: ApplyPushForge,
  result: ApplyPushResult,
  duplicateKeys: ReadonlySet<string>,
): Promise<void> {
  if (duplicateKeys.has(targetKey({ kind: "mr", iid: mrIid }))) return;
  if (!forge.getChange) {
    result.failed.push({
      path: item.path,
      message: "merge request state could not be read (no reader)",
    });
    return;
  }

  let current: RemoteMergeRequest;
  try {
    current = await forge.getChange(mrIid);
  } catch (error) {
    result.failed.push({ path: item.path, message: errorMessage(error) });
    return;
  }
  if (typeof current.state !== "string" || !current.state) {
    result.failed.push({
      path: item.path,
      message: "merge request state could not be read",
    });
    return;
  }
  if (current.state !== "open") {
    result.closed.push({ path: item.path, kind: "mr", iid: mrIid });
    return;
  }

  const body = mergeRequestWrite(current, authoredTitle(item));
  if (!body) {
    result.unchanged.push(item.path);
    return;
  }
  await forge.updateChange(mrIid, body);
  result.updated.push({ path: item.path, kind: "mr", iid: mrIid });
}

async function syncIssue(
  item: SyncPushItem,
  issueIid: number,
  payload: MirrorText,
  forge: ApplyPushForge,
  result: ApplyPushResult,
  duplicateKeys: ReadonlySet<string>,
): Promise<void> {
  if (duplicateKeys.has(targetKey({ kind: "issue", iid: issueIid }))) return;
  let current: RemoteIssue | null = null;
  if (forge.getIssue) {
    try {
      current = await forge.getIssue(issueIid);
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
    return;
  }
  await forge.updateIssue(issueIid, payload);
  result.updated.push({ path: item.path, kind: "issue", iid: issueIid });
}

async function syncOne(
  item: SyncPushItem,
  forge: ApplyPushForge,
  result: ApplyPushResult,
  duplicateKeys: ReadonlySet<string>,
): Promise<void> {
  // An item the push did not change stays in ownership grouping, but nothing
  // about it is written or reported.
  if (item.changed === false) return;

  const mrIid = item.frontmatter.mr_iid;
  const issueIid = item.frontmatter.gitlab_iid;
  const hasTarget =
    (typeof mrIid === "number" && mrIid > 0) ||
    (typeof issueIid === "number" && issueIid > 0);

  if (typeof mrIid === "number" && mrIid > 0) {
    await syncMergeRequest(item, mrIid, forge, result, duplicateKeys);
  }
  if (typeof issueIid === "number" && issueIid > 0) {
    await syncIssue(item, issueIid, issueText(item), forge, result, duplicateKeys);
  }

  if (!hasTarget) result.skipped.push(item.path);
}

/**
 * Upsert existing GitLab issues/MRs from collected .slopkit markdown.
 * Does not create new issues or MRs.
 *
 * Ownership is read from the whole pushed tree before any write: a target
 * claimed by two mirror files is reported and never written, even when this
 * push changed only one of them. Only items marked `changed` (or carrying no
 * changed flag at all) are considered for writes, and a merge request is only
 * written when its read says it is still open.
 */
export async function applyPushSync(
  items: SyncPushItem[],
  forge: ApplyPushForge,
): Promise<ApplyPushResult> {
  const duplicates = duplicateClaims(items);
  const duplicateKeys = new Set(
    duplicates.map((claim) => targetKey(claim.target)),
  );
  const result: ApplyPushResult = {
    updated: [],
    skipped: [],
    unchanged: [],
    duplicates: duplicates.map((claim) => ({
      kind: claim.target.kind,
      iid: claim.target.iid,
      paths: claim.paths,
    })),
    closed: [],
    failed: [],
  };
  for (const item of items) {
    try {
      await syncOne(item, forge, result, duplicateKeys);
    } catch (error) {
      result.failed.push({
        path: item.path,
        message: errorMessage(error),
      });
    }
  }
  return result;
}
