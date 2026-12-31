/**
 * The GitLab adapter of the forge port, over `GitLabClient`.
 *
 * It only translates: every call is one client call with the same request as
 * before, so moving a module onto the port changes no request GitLab sees.
 */
import type { GitLabClient, GitLabJob, GitLabMr, GitLabNote } from "../gitlab/client.ts";
import type {
  CiRestart,
  ChangeDiff,
  Change,
  ChangeNote,
  ChangePatch,
  ChangeState,
  CiJob,
  CommitCheck,
  Forge,
  ReadPatience,
  ReactionTarget,
  ForgeLinks,
  Issue,
  IssuePatch,
} from "./types.ts";
import { forgeLinks } from "./types.ts";

const STATES: Record<string, ChangeState> = {
  opened: "open",
  closed: "closed",
  merged: "merged",
  locked: "locked",
};

/** GitLab's merge request as a forge change. */
export function changeFromGitLab(mr: GitLabMr): Change {
  return {
    number: mr.iid,
    id: mr.id,
    title: mr.title,
    description: mr.description ?? null,
    state: STATES[mr.state] ?? "closed",
    ...(mr.author ? { author: mr.author } : {}),
    labels: mr.labels ?? [],
    draft: mr.draft === true,
    url: mr.web_url,
    sourceBranch: mr.source_branch,
    targetBranch: mr.target_branch,
    ...(mr.sha !== undefined ? { headSha: mr.sha } : {}),
    ...(mr.has_conflicts !== undefined ? { hasConflicts: mr.has_conflicts } : {}),
    ...(mr.merged_at !== undefined ? { mergedAt: mr.merged_at } : {}),
    ...(mr.detailed_merge_status !== undefined
      ? { mergeStatus: mr.detailed_merge_status }
      : {}),
  };
}

/** A GitLab note as a forge change note. */
export function noteFromGitLab(note: GitLabNote): ChangeNote {
  return {
    id: note.id,
    body: note.body,
    system: note.system === true,
    createdAt: note.created_at,
    ...(note.author ? { author: note.author } : {}),
  };
}

/** A change patch as GitLab's MR update body: labels are one comma list. */
export function gitLabUpdateBody(patch: ChangePatch): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (patch.title !== undefined) body.title = patch.title;
  if (patch.description !== undefined) body.description = patch.description;
  if (patch.labels !== undefined) body.labels = patch.labels.join(",");
  if (patch.draft !== undefined) body.draft = patch.draft;
  return body;
}

/** A GitLab job as a forge CI job. */
function jobFromGitLab(job: GitLabJob): CiJob {
  return {
    id: job.id,
    name: job.name,
    status: job.status,
    ...(job.web_url !== undefined ? { url: job.web_url } : {}),
  };
}

/**
 * The environment tiers a restart may deploy to. `other` is left out: GitLab
 * gives it to any name it does not recognise, and agency's own hosted
 * production (`cloud`) carries it.
 */
const NON_PRODUCTION_TIERS = new Set(["development", "testing", "staging"]);

export class GitLabForge implements Forge {
  readonly kind = "gitlab" as const;

  readonly client: GitLabClient;

  private webUrl: Promise<string | null> | null = null;

  constructor(client: GitLabClient) {
    this.client = client;
  }

  async links(): Promise<ForgeLinks | null> {
    this.webUrl ??= this.client.getProject().then((project) => project.web_url ?? null);
    this.webUrl.catch(() => {
      this.webUrl = null;
    });
    const base = await this.webUrl;
    return base ? forgeLinks("gitlab", base) : null;
  }

  async getRepoPath(): Promise<string | null> {
    return (await this.client.getProject()).path_with_namespace ?? null;
  }

  async getDefaultBranch(): Promise<string | null> {
    return (await this.client.getProject()).default_branch ?? null;
  }

  async listOpenChanges(): Promise<Change[]> {
    return (await this.client.listOpenMergeRequests()).map(changeFromGitLab);
  }

  async listChanges(): Promise<Change[]> {
    return (await this.client.listAllMergeRequests()).map(changeFromGitLab);
  }

  async listChangeNotes(number: number): Promise<ChangeNote[]> {
    return (await this.client.listMrNotes(number)).map(noteFromGitLab);
  }

  ensureWebhook(input: { url: string; secret?: string }) {
    return this.client.ensureProjectWebhook({
      url: input.url,
      ...(input.secret !== undefined ? { token: input.secret } : {}),
    });
  }

  async getChange(number: number): Promise<Change> {
    return changeFromGitLab(await this.client.getMergeRequest(number));
  }

  async updateChange(number: number, patch: ChangePatch): Promise<void> {
    await this.client.updateMergeRequest(number, gitLabUpdateBody(patch));
  }

  async createChange(
    input: Parameters<Forge["createChange"]>[0],
  ): Promise<Change> {
    return changeFromGitLab(await this.client.createMergeRequest(input));
  }

  async listMergedChangesSince(since: string): Promise<Change[]> {
    return (await this.client.listMergedMergeRequests({ updatedAfter: since }))
      .map(changeFromGitLab);
  }

  async listChangesCreatedSince(since: string): Promise<Change[]> {
    return (await this.client.listMergeRequestsCreatedSince(since))
      .map(changeFromGitLab);
  }

  async listChangesBySourceBranch(branch: string): Promise<Change[]> {
    return (await this.client.listMergeRequestsBySourceBranch(branch))
      .map(changeFromGitLab);
  }

  async listChangesForCommit(sha: string): Promise<Change[]> {
    return (await this.client.mergeRequestsForCommit(sha)).map(changeFromGitLab);
  }

  async listCommitsSince(opts: { ref: string; since: string }) {
    return (await this.client.listCommitsSince(opts)).map((c) => ({
      sha: c.id,
      title: c.title,
      parentShas: c.parent_ids ?? [],
    }));
  }

  upsertLabel(label: { name: string; color: string; description: string }) {
    return this.client.upsertLabel(label);
  }

  async listOpenChangesByLabels(labels: readonly string[]): Promise<Change[]> {
    const { mrs } = await this.client.listMergeRequestsByLabels(labels);
    return mrs.map(changeFromGitLab);
  }

  async mergeChange(
    number: number,
    opts?: { sha?: string; whenChecksPass?: boolean },
  ): Promise<Change> {
    return changeFromGitLab(await this.client.mergeMergeRequest(number, {
      ...(opts?.sha ? { sha: opts.sha } : {}),
      ...(opts?.whenChecksPass ? { whenPipelineSucceeds: true } : {}),
    }));
  }

  async listChangeDiffs(number: number): Promise<ChangeDiff[]> {
    return (await this.client.listMrDiffs(number)).map((d) => ({
      oldPath: d.old_path,
      newPath: d.new_path,
      diff: d.diff,
      newFile: d.new_file === true,
      deletedFile: d.deleted_file === true,
      renamedFile: d.renamed_file === true,
    }));
  }

  /** Developer (30) or above may push and merge. */
  async canWrite(): Promise<boolean> {
    return (await this.client.accessLevel()) >= 30;
  }

  async listCiRuns(number: number) {
    const pipelines = await this.client.listMergeRequestPipelines(number);
    return pipelines.map((p) => ({
      id: p.id,
      status: p.status,
      ...(p.web_url !== undefined ? { url: p.web_url } : {}),
    }));
  }

  async listCiRunJobs(runId: number): Promise<CiJob[] | null> {
    try {
      return (await this.client.listPipelineJobs(runId)).map(jobFromGitLab);
    } catch {
      // The paginated read failed (a non-2xx page, a broken cursor, a network
      // error) and must not read as an empty job list.
      return null;
    }
  }

  readonly ciRestart: CiRestart = {
    latestRun: async (number) => {
      // `external` pipelines hold only commit statuses (`agency/review`), so
      // they have no job to restart.
      const pipeline = (await this.client.listMergeRequestPipelines(number))
        .find((p) => p.source !== "external");
      if (!pipeline) return null;
      const jobs = await this.client.listPipelineJobs(pipeline.id);
      return {
        id: pipeline.id,
        status: pipeline.status,
        sha: pipeline.sha ?? "",
        ...(pipeline.web_url !== undefined ? { url: pipeline.web_url } : {}),
        jobs: jobs.map(jobFromGitLab),
      };
    },
    deploysToProduction: async (jobId) => {
      const environment = await this.client.jobEnvironment(jobId);
      return environment !== null &&
        !NON_PRODUCTION_TIERS.has(environment.tier ?? "");
    },
    restart: async (jobId) => {
      const job = await this.client.retryJob(jobId);
      // GitLab hands a manual job's retry back unstarted.
      return jobFromGitLab(
        job.status === "manual" ? await this.client.playJob(job.id) : job,
      );
    },
  };

  async latestDefaultBranchPipeline() {
    const branch = await this.getDefaultBranch();
    if (!branch) return null;
    const pipelines = await this.client.listProjectPipelines({
      ref: branch,
      perPage: 20,
    });
    // A merged-results pipeline can carry the default branch's ref while
    // belonging to an MR; it must not decide whether the branch is green.
    const pipeline = pipelines.find((p) => p.source !== "merge_request_event");
    if (!pipeline) return null;
    return {
      id: pipeline.id,
      status: pipeline.status,
      ...(pipeline.web_url !== undefined ? { url: pipeline.web_url } : {}),
    };
  }

  readChangeContext(number: number, opts?: { patience?: ReadPatience }) {
    return this.client.readMrContext(number, opts?.patience);
  }

  listLabelEvents(number: number) {
    return this.client.fetchMrLabelEvents(number);
  }

  addChangeNote(number: number, body: string) {
    return this.client.createMrNote(number, body);
  }

  listReactions(target: ReactionTarget) {
    return this.client.listAwardEmoji({
      mrIid: target.change,
      ...(target.noteId != null ? { noteId: target.noteId } : {}),
    });
  }

  addReaction(target: ReactionTarget & { name: string }) {
    return this.client.awardEmoji({
      mrIid: target.change,
      name: target.name,
      ...(target.noteId != null ? { noteId: target.noteId } : {}),
    });
  }

  addCommitComment(sha: string, body: string) {
    return this.client.createCommitComment(sha, body);
  }

  setCommitCheck(check: CommitCheck): Promise<void> {
    return this.client.setCommitStatus(check.sha, {
      state: check.state === "failure" ? "failed" : check.state,
      name: check.name,
      ...(check.description ? { description: check.description } : {}),
      ...(check.url ? { targetUrl: check.url } : {}),
    });
  }

  uploadFile(path: string) {
    return this.client.uploadFile(path);
  }

  async getIssue(number: number): Promise<Issue> {
    const issue = await this.client.getIssue(number);
    return {
      number: issue.iid,
      title: issue.title ?? "",
      description: issue.description ?? "",
      state: issue.state === "closed" ? "closed" : "open",
      url: issue.web_url ?? "",
    };
  }

  addIssueNote(number: number, body: string) {
    return this.client.createIssueNote(number, body);
  }

  async updateIssue(number: number, patch: IssuePatch): Promise<void> {
    const { state, ...rest } = patch;
    await this.client.updateIssue(number, {
      ...gitLabUpdateBody(rest),
      ...(state ? { state_event: state === "closed" ? "close" : "reopen" } : {}),
    });
  }

  listTree(path: string, ref: string) {
    return this.client.listTree(path, ref);
  }

  compareCommits(from: string, to: string) {
    return this.client.compareChanges(from, to);
  }

  getFile(path: string, ref: string) {
    return this.client.getFile(path, ref);
  }

  createBranch(branch: string, ref: string) {
    return this.client.createBranch(branch, ref);
  }

  commitFiles(input: Parameters<Forge["commitFiles"]>[0]) {
    return this.client.commitFiles(input);
  }
}

export function gitLabForge(client: GitLabClient): GitLabForge {
  return new GitLabForge(client);
}
