/**
 * The forge port: what agency needs from a code host, in words that are not
 * GitLab's. Spec: `docs/superpowers/specs/2026-12-19-multi-forge-github-design.md`.
 *
 * A `Forge` is bound to one repository, as `GitLabClient` is bound to one
 * project. It grows one consumer at a time: a method lands here when a module
 * moves onto the port, so nothing here is speculative.
 */
import type { MrContext, MrContextPatience } from "../gitlab/mr-context.ts";
import type { LabelEvent } from "../gitlab/mr-history.ts";

/**
 * What a wake reads about a change: label events with their actors, a title
 * and description snapshot, the newest notes and commits. Already projected
 * out of the host's shapes, in `../gitlab/mr-context-rows.ts`.
 */
export type ChangeContext = MrContext;

/** How hard a context read retries; absent means one attempt. */
export type ReadPatience = MrContextPatience;

export type ForgeKind = "gitlab" | "github";

/**
 * Web links into a repository on its host, for tool results a person or a
 * chat transcript can open.
 */
export type ForgeLinks = {
  /** The repository's own page. */
  repo: string;
  change(number: number): string;
  /** One comment on a change. */
  changeNote(number: number, noteId: number): string;
  commit(sha: string): string;
  branch(name: string): string;
};

/** Build the links for a repository whose web URL is `base`. */
export function forgeLinks(kind: ForgeKind, base: string): ForgeLinks {
  const repo = base.replace(/\/+$/, "");
  if (kind === "github") {
    return {
      repo,
      change: (number) => `${repo}/pull/${number}`,
      changeNote: (number, noteId) => `${repo}/pull/${number}#issuecomment-${noteId}`,
      commit: (sha) => `${repo}/commit/${sha}`,
      branch: (name) => `${repo}/tree/${name}`,
    };
  }
  return {
    repo,
    change: (number) => `${repo}/-/merge_requests/${number}`,
    changeNote: (number, noteId) => `${repo}/-/merge_requests/${number}#note_${noteId}`,
    commit: (sha) => `${repo}/-/commit/${sha}`,
    branch: (name) => `${repo}/-/tree/${name}`,
  };
}

export type ForgeActor = {
  id?: number;
  username?: string;
  name?: string;
};

/**
 * Where a change stands. GitLab's `opened` is `open`; `locked` is GitLab's
 * brief state while a merge is in progress, kept so no caller reads it as
 * open by accident.
 */
export type ChangeState = "open" | "closed" | "merged" | "locked";

/** A merge request (GitLab) or pull request (GitHub). */
export type Change = {
  /** The repo-scoped number people write: GitLab's iid, GitHub's number. */
  number: number;
  /** The host-wide id. */
  id: number;
  title: string;
  description: string | null;
  state: ChangeState;
  author?: ForgeActor;
  labels: string[];
  draft: boolean;
  url: string;
  sourceBranch: string;
  targetBranch: string;
  /** The head commit. */
  headSha?: string;
  hasConflicts?: boolean;
  /** When it merged; null or absent until it does. */
  mergedAt?: string | null;
  /**
   * The host's own word for what would stop a merge now (GitLab's
   * `detailed_merge_status`: `mergeable`, `conflict`, `ci_must_pass`, …);
   * null when the host does not say.
   */
  mergeStatus?: string | null;
};

/** One comment on a change. */
export type ChangeNote = {
  id: number;
  body: string;
  /** The host's own activity notes (label changes, approvals, pushes). */
  system: boolean;
  createdAt: string;
  author?: ForgeActor;
};

/** One file's diff in a change, unified format. */
export type ChangeDiff = {
  oldPath: string;
  newPath: string;
  diff: string;
  newFile: boolean;
  deletedFile: boolean;
  renamedFile: boolean;
};

/** Fields a change update may set; absent fields are left alone. */
export type IssuePatch = {
  title?: string;
  description?: string;
  state?: "open" | "closed";
};

export type ChangePatch = {
  title?: string;
  description?: string;
  /** The whole label list, replacing the current one. */
  labels?: readonly string[];
  draft?: boolean;
};

export type NewChange = {
  sourceBranch: string;
  targetBranch: string;
  title: string;
  description?: string;
  labels?: string[];
  draft?: boolean;
};

/**
 * One CI run for a change: a GitLab pipeline, a GitHub workflow run. `status`
 * is the host's own word for now (`success`, `failed`, `skipped`, `manual`,
 * …); the merge gate is the only reader.
 */
export type CiRun = {
  id: number;
  status: string;
  url?: string;
};

/** One job of a CI run. `status` is the host's own word, as on `CiRun`. */
export type CiJob = {
  id: number;
  name: string;
  status: string;
  url?: string;
};

/** A change's latest CI run: the commit it ran on and each job's newest attempt. */
export type CiRunJobs = CiRun & {
  sha: string;
  jobs: CiJob[];
};

/**
 * Restarting one job of a change's CI. The three calls come together: a host
 * without them has no restart, and `mr_restart_job` says so.
 */
export type CiRestart = {
  /** The change's latest run with its jobs, or null when none ran. */
  latestRun(number: number): Promise<CiRunJobs | null>;
  /**
   * Whether the job deploys somewhere other than a review, test or staging
   * environment. An environment the host cannot place counts as production.
   */
  deploysToProduction(jobId: number): Promise<boolean>;
  /** Run the job again on the same commit; answers the new attempt. */
  restart(jobId: number): Promise<CiJob>;
};

/** A change, or one note on it. `name` is the host's emoji name. */
/** An issue as the relay reads it: what a summon on it is about. */
export type Issue = {
  number: number;
  title: string;
  description: string;
  state: "open" | "closed";
  url: string;
};

export type ReactionTarget = { change: number; noteId?: number };

export type FileAction = {
  action: "create" | "update" | "delete";
  filePath: string;
  content?: string;
};

export type CommitInput = {
  branch: string;
  commitMessage: string;
  actions: FileAction[];
  authorName?: string;
  authorEmail?: string;
};

/** A verdict check on a commit: `agency/review`, `agency/test`. */
export type CommitCheck = {
  sha: string;
  name: string;
  state: "pending" | "success" | "failure";
  description?: string;
  url?: string;
};

export interface Forge {
  readonly kind: ForgeKind;

  /** The repository's path on its host (`group/project`, `owner/repo`). */
  getRepoPath(): Promise<string | null>;
  /**
   * Web links into the repository, or null when the host does not say where
   * it is. Optional: a forge without it simply returns results with no links.
   */
  links?(): Promise<ForgeLinks | null>;
  /** The repository's default branch, or null when the host does not say. */
  getDefaultBranch(): Promise<string | null>;
  /** Point a webhook of this repository at `url`, creating or updating it. */
  ensureWebhook(input: {
    url: string;
    secret?: string;
  }): Promise<{ id: number; action: "created" | "updated" }>;

  getChange(number: number): Promise<Change>;
  updateChange(number: number, patch: ChangePatch): Promise<void>;
  createChange(input: NewChange): Promise<Change>;
  /** Every open change. */
  listOpenChanges(): Promise<Change[]>;
  /** Every change in any state. */
  listChanges(): Promise<Change[]>;
  /** Every comment on a change, oldest first. */
  listChangeNotes(number: number): Promise<ChangeNote[]>;
  /** Changes merged after `since` (one page, newest first). */
  listMergedChangesSince(since: string): Promise<Change[]>;
  /** Changes in any state opened at or after `since`. */
  listChangesCreatedSince(since: string): Promise<Change[]>;
  /** Changes in any state whose source branch is exactly `branch`. */
  listChangesBySourceBranch(branch: string): Promise<Change[]>;
  /** The changes a commit belongs to, in any state. */
  listChangesForCommit(sha: string): Promise<Change[]>;
  /** Commits on `ref` since `since`, newest first. */
  listCommitsSince(opts: { ref: string; since: string }): Promise<
    Array<{ sha: string; title: string; parentShas: string[] }>
  >;
  /** Create a repository label, or update it when it exists. */
  upsertLabel(label: {
    name: string;
    color: string;
    description: string;
  }): Promise<"created" | "updated">;
  /** Open changes carrying any of `labels`, each once. */
  listOpenChangesByLabels(labels: readonly string[]): Promise<Change[]>;
  /**
   * Merge at `sha` when given; answers the change as the host left it. With
   * `whenChecksPass` the host merges once its required checks pass
   * (GitLab's merge-when-pipeline-succeeds, GitHub's auto-merge).
   */
  mergeChange(
    number: number,
    opts?: { sha?: string; whenChecksPass?: boolean },
  ): Promise<Change>;
  /** The change's file diffs. */
  listChangeDiffs(number: number): Promise<ChangeDiff[]>;
  /** Whether the token may write to the repository (push, merge, label). */
  canWrite(): Promise<boolean>;
  /** The change's newest CI runs, newest first. */
  listCiRuns(number: number): Promise<CiRun[]>;
  /**
   * Every job of one CI run, or null when this forge cannot list a run's jobs
   * or the read failed. A readable empty list means the run has no jobs.
   * Optional: GitHub's adapter has no job listing yet, so a failed run there
   * keeps its failed reading.
   */
  listCiRunJobs?(runId: number): Promise<CiJob[] | null>;
  /** Restarting a failed CI job. Optional: GitHub's adapter has none yet. */
  readonly ciRestart?: CiRestart;
  /** The latest pipeline on the repository's default branch, or null when none ran. */
  latestDefaultBranchPipeline(): Promise<CiRun | null>;
  readChangeContext(
    number: number,
    opts?: { patience?: ReadPatience },
  ): Promise<ChangeContext>;
  /** Label adds and removals on a change, oldest first. */
  listLabelEvents(number: number): Promise<LabelEvent[]>;

  addChangeNote(number: number, body: string): Promise<{ id: number }>;
  /** Emoji reactions on a change, or on one of its notes. */
  listReactions(
    target: ReactionTarget,
  ): Promise<Array<{ name: string; user?: ForgeActor }>>;
  /** React once; a reaction this identity already gave is `duplicate`. */
  addReaction(
    target: ReactionTarget & { name: string },
  ): Promise<{ duplicate: boolean }>;
  addCommitComment(sha: string, body: string): Promise<{ id?: number }>;
  /**
   * Publish a verdict on a commit as a commit status (GitLab, and GitHub,
   * where a ruleset can require it like a check), replacing that name's
   * earlier state.
   */
  setCommitCheck(check: CommitCheck): Promise<void>;
  /** Upload a local file; `markdown` is ready to paste into a note. */
  uploadFile(path: string): Promise<{ markdown: string }>;

  /** An issue's title, description and state. */
  getIssue(number: number): Promise<Issue>;
  /** Comment on an issue. */
  addIssueNote(number: number, body: string): Promise<{ id?: number }>;
  /** Update an issue's title, description or state; absent fields are left alone. */
  updateIssue(number: number, patch: IssuePatch): Promise<void>;

  /** Every entry under `path` at `ref`, recursively; empty when it is absent. */
  listTree(
    path: string,
    ref: string,
  ): Promise<Array<{ path: string; type: string; name?: string }>>;
  /**
   * Paths changed between two commits. `truncated` says the host capped or
   * timed out the comparison, so the list may be incomplete.
   */
  compareCommits(from: string, to: string): Promise<{
    paths: string[];
    truncated: boolean;
    truncationReason?: string;
  }>;
  /** A file's text at `ref`, or null when it does not exist there. */
  getFile(path: string, ref: string): Promise<string | null>;
  /** Create `branch` from `ref`; an existing branch is not an error. */
  createBranch(branch: string, ref: string): Promise<void>;
  commitFiles(input: CommitInput): Promise<void>;
}
