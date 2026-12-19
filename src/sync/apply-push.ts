import { errorMessage } from "../errors.ts";
import { undraftTitle } from "../gitlab/client.ts";
import {
  bodyWithoutOwnedBlocks,
  carryOwnedBlocks,
} from "../tools/core/description.ts";
import { duplicateClaims, targetKey } from "./ownership.ts";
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
   * Current state of the target. The push sync never writes blind: a target
   * that is merged or closed is skipped, and a read that fails or is missing
   * is counted as failed instead of guessing its state.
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
  description?: string | null;
  title?: string;
  draft?: boolean;
  state?: string;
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

async function syncMergeRequest(
  item: SyncPushItem,
  mrIid: number,
  payload: Record<string, unknown>,
  gitlab: ApplyPushGitlab,
  result: ApplyPushResult,
  duplicateKeys: ReadonlySet<string>,
): Promise<void> {
  if (duplicateKeys.has(targetKey({ kind: "mr", iid: mrIid }))) return;
  if (!gitlab.getMergeRequest) {
    result.failed.push({
      path: item.path,
      message: "merge request state could not be read (no reader)",
    });
    return;
  }

  let current: RemoteMergeRequest;
  try {
    current = await gitlab.getMergeRequest(mrIid);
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
  if (current.state !== "opened") {
    result.closed.push({ path: item.path, kind: "mr", iid: mrIid });
    return;
  }

  const body = mergeRequestWrite(current, payload);
  if (!body) {
    result.unchanged.push(item.path);
    return;
  }
  await gitlab.updateMergeRequest(mrIid, body);
  result.updated.push({ path: item.path, kind: "mr", iid: mrIid });
}

async function syncIssue(
  item: SyncPushItem,
  issueIid: number,
  payload: Record<string, unknown>,
  gitlab: ApplyPushGitlab,
  result: ApplyPushResult,
  duplicateKeys: ReadonlySet<string>,
): Promise<void> {
  if (duplicateKeys.has(targetKey({ kind: "issue", iid: issueIid }))) return;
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
    return;
  }
  await gitlab.updateIssue(issueIid, payload);
  result.updated.push({ path: item.path, kind: "issue", iid: issueIid });
}

async function syncOne(
  item: SyncPushItem,
  gitlab: ApplyPushGitlab,
  result: ApplyPushResult,
  duplicateKeys: ReadonlySet<string>,
): Promise<void> {
  // An item the push did not change stays in ownership grouping, but nothing
  // about it is written or reported.
  if (item.changed === false) return;

  const mrIid = item.frontmatter.mr_iid;
  const issueIid = item.frontmatter.gitlab_iid;
  const payload = descriptionBody(item);
  const hasTarget =
    (typeof mrIid === "number" && mrIid > 0) ||
    (typeof issueIid === "number" && issueIid > 0);

  if (typeof mrIid === "number" && mrIid > 0) {
    await syncMergeRequest(item, mrIid, payload, gitlab, result, duplicateKeys);
  }
  if (typeof issueIid === "number" && issueIid > 0) {
    await syncIssue(item, issueIid, payload, gitlab, result, duplicateKeys);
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
  gitlab: ApplyPushGitlab,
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
      await syncOne(item, gitlab, result, duplicateKeys);
    } catch (error) {
      result.failed.push({
        path: item.path,
        message: errorMessage(error),
      });
    }
  }
  return result;
}
