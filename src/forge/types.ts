/**
 * The forge port: what agency needs from a code host, in words that are not
 * GitLab's. Spec: `docs/superpowers/specs/2026-12-19-multi-forge-github-design.md`.
 *
 * A `Forge` is bound to one repository, as `GitLabClient` is bound to one
 * project. It grows one consumer at a time: a method lands here when a module
 * moves onto the port, so nothing here is speculative.
 */
import type { LabelEvent } from "../gitlab/mr-history.ts";

export type ForgeKind = "gitlab" | "github";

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
  /**
   * The host's own word for what would stop a merge now (GitLab's
   * `detailed_merge_status`: `mergeable`, `conflict`, `ci_must_pass`, …);
   * null when the host does not say.
   */
  mergeStatus?: string | null;
};

/** Fields a change update may set; absent fields are left alone. */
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

export interface Forge {
  readonly kind: ForgeKind;

  /** The repository's path on its host (`group/project`, `owner/repo`). */
  getRepoPath(): Promise<string | null>;
  /** Point a webhook of this repository at `url`, creating or updating it. */
  ensureWebhook(input: {
    url: string;
    secret?: string;
  }): Promise<{ id: number; action: "created" | "updated" }>;

  getChange(number: number): Promise<Change>;
  updateChange(number: number, patch: ChangePatch): Promise<void>;
  createChange(input: NewChange): Promise<Change>;
  /** Open changes carrying any of `labels`, each once. */
  listOpenChangesByLabels(labels: readonly string[]): Promise<Change[]>;
  /** Merge at `sha` when given; answers the change as the host left it. */
  mergeChange(number: number, opts?: { sha?: string }): Promise<Change>;
  /** The change's newest CI runs, newest first. */
  listCiRuns(number: number): Promise<CiRun[]>;
  /** Label adds and removals on a change, oldest first. */
  listLabelEvents(number: number): Promise<LabelEvent[]>;

  addChangeNote(number: number, body: string): Promise<{ id: number }>;
  addCommitComment(sha: string, body: string): Promise<{ id?: number }>;
  /** Upload a local file; `markdown` is ready to paste into a note. */
  uploadFile(path: string): Promise<{ markdown: string }>;

  /** A file's text at `ref`, or null when it does not exist there. */
  getFile(path: string, ref: string): Promise<string | null>;
  /** Create `branch` from `ref`; an existing branch is not an error. */
  createBranch(branch: string, ref: string): Promise<void>;
  commitFiles(input: CommitInput): Promise<void>;
}
