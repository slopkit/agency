/**
 * The GitHub adapter of the forge port, over GitHub's REST API (GraphQL for
 * draft state and auto-merge, which REST does not offer).
 *
 * Agency's words stay GitLab's where the port has none of its own: labels go
 * through `./github-labels.ts` (`status::draft` ⇄ `status:draft`), reaction
 * names through `REACTIONS`, and CI states read as GitLab's pipeline words so
 * the merge gate needs one vocabulary.
 */
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import type { LabelEvent } from "../gitlab/mr-history.ts";
import type {
  LabelEventWithUser,
  MrCommit,
  MrNote,
} from "../gitlab/mr-context-rows.ts";
import { withRetry } from "../gitlab/retry.ts";
import { undraftTitle } from "../gitlab/client.ts";
import {
  GITHUB_WEB_URL,
  githubFetch,
  githubGraphql,
  githubPages,
  githubRequest,
  GitHubRequestError,
  type GitHubCall,
} from "../github/http.ts";
import {
  fromGitHubLabel,
  fromGitHubLabels,
  toGitHubLabel,
  gitHubLabelsInText,
} from "./github-labels.ts";
import type {
  Change,
  ChangeContext,
  ChangeDiff,
  ChangeNote,
  ChangePatch,
  CiRun,
  CommitCheck,
  CommitInput,
  Forge,
  ForgeActor,
  NewChange,
  ReactionTarget,
  ReadPatience,
  ForgeLinks,
  Issue,
  IssuePatch,
} from "./types.ts";
import { forgeLinks } from "./types.ts";

type GhUser = { id?: number; login?: string; name?: string | null; type?: string };
type GhLabel = { name?: string | null };

export type GitHubPull = {
  number: number;
  id: number;
  node_id?: string;
  title: string;
  body?: string | null;
  state: "open" | "closed";
  created_at?: string;
  merged_at?: string | null;
  merged?: boolean;
  draft?: boolean;
  html_url: string;
  user?: GhUser | null;
  labels?: GhLabel[];
  head: { ref: string; sha?: string };
  base: { ref: string };
  mergeable?: boolean | null;
  mergeable_state?: string | null;
};

type GhComment = {
  id: number;
  body?: string | null;
  created_at: string;
  user?: GhUser | null;
  path?: string;
  line?: number | null;
  original_line?: number | null;
};

type GhIssueEvent = {
  event: string;
  created_at: string;
  label?: { name?: string };
  actor?: GhUser | null;
};

type GhRun = {
  id: number;
  status?: string | null;
  conclusion?: string | null;
  html_url?: string;
  head_sha?: string;
};

function actor(user: GhUser | null | undefined): ForgeActor | undefined {
  if (!user) return undefined;
  return {
    ...(user.id !== undefined ? { id: user.id } : {}),
    ...(user.login !== undefined ? { username: user.login } : {}),
    ...(user.name ? { name: user.name } : {}),
  };
}

/** GitHub's `mergeable_state` in GitLab's `detailed_merge_status` words. */
const MERGE_STATES: Record<string, string> = {
  clean: "mergeable",
  unstable: "mergeable",
  has_hooks: "mergeable",
  dirty: "conflict",
  blocked: "not_approved",
  behind: "need_rebase",
  draft: "draft_status",
  unknown: "checking",
};

/** A pull request as a forge change. */
export function changeFromGitHub(pr: GitHubPull): Change {
  const merged = Boolean(pr.merged_at) || pr.merged === true;
  const author = actor(pr.user);
  return {
    number: pr.number,
    id: pr.id,
    title: pr.title,
    description: pr.body ?? null,
    state: merged ? "merged" : pr.state === "open" ? "open" : "closed",
    ...(author ? { author } : {}),
    labels: fromGitHubLabels(pr.labels),
    draft: pr.draft === true,
    url: pr.html_url,
    sourceBranch: pr.head.ref,
    targetBranch: pr.base.ref,
    ...(pr.head.sha ? { headSha: pr.head.sha } : {}),
    ...(pr.mergeable_state === "dirty" ? { hasConflicts: true } : pr.mergeable === true ? { hasConflicts: false } : {}),
    mergedAt: pr.merged_at ?? null,
    ...(pr.mergeable_state
      ? { mergeStatus: MERGE_STATES[pr.mergeable_state] ?? pr.mergeable_state }
      : {}),
  };
}

function noteFromGitHub(c: GhComment): ChangeNote {
  const author = actor(c.user);
  return {
    id: c.id,
    body: c.body ?? "",
    system: false,
    createdAt: c.created_at,
    ...(author ? { author } : {}),
  };
}

/**
 * Agency's reaction names (GitLab's emoji names) as GitHub's eight reactions.
 * GitHub has no check mark or cross, so a finished wake shows a rocket and a
 * failed one a confused face.
 */
export const REACTIONS: Record<string, string> = {
  thumbsup: "+1",
  thumbsdown: "-1",
  eyes: "eyes",
  white_check_mark: "rocket",
  rocket: "rocket",
  x: "confused",
  confused: "confused",
  tada: "hooray",
  heart: "heart",
  laughing: "laugh",
  smile: "laugh",
};

const REACTION_NAMES: Record<string, string> = {
  "+1": "thumbsup",
  "-1": "thumbsdown",
  eyes: "eyes",
  rocket: "white_check_mark",
  confused: "x",
  hooray: "tada",
  heart: "heart",
  laugh: "laughing",
};

/** A workflow run's state in GitLab's pipeline words. */
export function ciStatus(run: Pick<GhRun, "status" | "conclusion">): string {
  if (run.status !== "completed") {
    return run.status === "in_progress" ? "running" : "pending";
  }
  switch (run.conclusion) {
    case "success":
      return "success";
    case "cancelled":
    case "stale":
      return "canceled";
    case "skipped":
    case "neutral":
      return "skipped";
    case "action_required":
      return "manual";
    default:
      return "failed";
  }
}

/** Workflow runs for one commit as one run: red if any failed, then running. */
export function combineRuns(runs: GhRun[]): CiRun | null {
  if (runs.length === 0) return null;
  const statuses = runs.map(ciStatus);
  const ran = statuses.filter((s) => s !== "skipped" && s !== "manual");
  let status: string;
  if (ran.length === 0) status = statuses.includes("manual") ? "manual" : "skipped";
  else if (ran.some((s) => s === "failed" || s === "canceled")) {
    status = ran.includes("failed") ? "failed" : "canceled";
  } else if (ran.some((s) => s === "running" || s === "pending")) {
    status = ran.includes("running") ? "running" : "pending";
  } else status = "success";
  const shown = runs.find((r) => ciStatus(r) === status) ?? runs[0]!;
  return {
    id: shown.id,
    status,
    ...(shown.html_url ? { url: shown.html_url } : {}),
  };
}

function firstLine(text: string): string {
  return text.split("\n", 1)[0] ?? "";
}

function enc(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

export type GitHubForgeConfig = GitHubCall & {
  /** `owner/repo`, or the repository's numeric id. */
  repo: string;
  /** Branch that `uploadFile` commits attachments to. */
  uploadBranch?: string;
};

export class GitHubForge implements Forge {
  readonly kind = "github" as const;

  readonly call: GitHubCall;
  /** `owner/repo`, or the repository's numeric id. */
  readonly repo: string;
  /** `/repos/owner/repo`, or `/repositories/<id>`, which GitHub serves alike. */
  private readonly prefix: string;
  private readonly uploadBranch: string;
  private repoInfo: Promise<{
    full_name: string;
    default_branch?: string;
    html_url?: string;
    permissions?: { push?: boolean };
  }> | null = null;

  constructor(config: GitHubForgeConfig) {
    const { repo, uploadBranch, ...call } = config;
    this.call = call;
    this.repo = repo;
    this.prefix = /^\d+$/.test(repo) ? `/repositories/${repo}` : `/repos/${repo}`;
    this.uploadBranch = uploadBranch ?? "agency-uploads";
  }

  private get<T>(path: string): Promise<T> {
    return githubRequest<T>(this.call, { path: `${this.prefix}${path}` });
  }

  private send<T>(method: string, path: string, body?: unknown): Promise<T> {
    return githubRequest<T>(this.call, {
      method,
      path: `${this.prefix}${path}`,
      ...(body !== undefined ? { body } : {}),
    });
  }

  private pages<T>(path: string, pick?: (page: unknown) => T[]): Promise<T[]> {
    return githubPages<T>(this.call, `${this.prefix}${path}`, pick);
  }

  private info() {
    this.repoInfo ??= this.get<{
      full_name: string;
      default_branch?: string;
      html_url?: string;
      permissions?: { push?: boolean };
    }>("");
    this.repoInfo.catch(() => {
      this.repoInfo = null;
    });
    return this.repoInfo;
  }

  /** `owner/repo`, read from GitHub when the forge was built from an id. */
  private async fullName(): Promise<string> {
    return this.repo.includes("/")
      ? this.repo
      : (await this.getRepoPath()) ?? this.repo;
  }

  async getRepoPath(): Promise<string | null> {
    return (await this.info()).full_name ?? null;
  }

  async getDefaultBranch(): Promise<string | null> {
    return (await this.info()).default_branch ?? null;
  }

  async links(): Promise<ForgeLinks | null> {
    const base = (await this.info()).html_url;
    return base ? forgeLinks("github", base) : null;
  }

  async ensureWebhook(input: { url: string; secret?: string }) {
    const hooks = await this.pages<{ id: number; config?: { url?: string } }>(
      "/hooks",
    );
    const config = {
      url: input.url,
      content_type: "json",
      insecure_ssl: "0",
      ...(input.secret !== undefined ? { secret: input.secret } : {}),
    };
    const events = [
      "pull_request",
      "pull_request_review",
      "pull_request_review_comment",
      "issue_comment",
      "issues",
      "push",
      "workflow_run",
    ];
    const existing = hooks.find((h) => h.config?.url === input.url);
    if (existing) {
      await this.send("PATCH", `/hooks/${existing.id}`, {
        config,
        events,
        active: true,
      });
      return { id: existing.id, action: "updated" as const };
    }
    const created = await this.send<{ id: number }>("POST", "/hooks", {
      name: "web",
      config,
      events,
      active: true,
    });
    return { id: created.id, action: "created" as const };
  }

  private getPull(number: number): Promise<GitHubPull> {
    return this.get<GitHubPull>(`/pulls/${number}`);
  }

  async getChange(number: number): Promise<Change> {
    return changeFromGitHub(await this.getPull(number));
  }

  async updateChange(number: number, patch: ChangePatch): Promise<void> {
    const body: Record<string, unknown> = {};
    // GitLab keeps draft in the title (`Draft: …`), and callers that mirror a
    // title keep that prefix. A pull request's draft is its own flag, so the
    // prefix would only be text in its title.
    if (patch.title !== undefined) body.title = undraftTitle(patch.title);
    if (patch.description !== undefined) body.body = patch.description;
    if (Object.keys(body).length > 0) {
      await this.send("PATCH", `/pulls/${number}`, body);
    }
    if (patch.labels !== undefined) await this.setLabels(number, patch.labels);
    if (patch.draft !== undefined) await this.setDraft(number, patch.draft);
  }

  /** Replace an issue's or pull request's labels. */
  async setLabels(number: number, labels: readonly string[]): Promise<void> {
    await this.send("PUT", `/issues/${number}/labels`, {
      labels: labels.map(toGitHubLabel),
    });
  }

  private async setDraft(number: number, draft: boolean): Promise<void> {
    const pr = await this.getPull(number);
    if ((pr.draft === true) === draft || !pr.node_id) return;
    const mutation = draft
      ? "mutation($id: ID!) { convertPullRequestToDraft(input: {pullRequestId: $id}) { clientMutationId } }"
      : "mutation($id: ID!) { markPullRequestReadyForReview(input: {pullRequestId: $id}) { clientMutationId } }";
    await githubGraphql(this.call, mutation, { id: pr.node_id });
  }

  async createChange(input: NewChange): Promise<Change> {
    const pr = await this.send<GitHubPull>("POST", "/pulls", {
      head: input.sourceBranch,
      base: input.targetBranch,
      title: undraftTitle(input.title),
      ...(input.description !== undefined ? { body: input.description } : {}),
      ...(input.draft !== undefined ? { draft: input.draft } : {}),
    });
    if (input.labels?.length) {
      await this.setLabels(pr.number, input.labels);
      return await this.getChange(pr.number);
    }
    return changeFromGitHub(pr);
  }

  async listOpenChanges(): Promise<Change[]> {
    return (await this.pages<GitHubPull>("/pulls?state=open")).map(
      changeFromGitHub,
    );
  }

  async listChanges(): Promise<Change[]> {
    return (await this.pages<GitHubPull>("/pulls?state=all")).map(
      changeFromGitHub,
    );
  }

  async listChangeNotes(number: number): Promise<ChangeNote[]> {
    const [comments, review] = await Promise.all([
      this.pages<GhComment>(`/issues/${number}/comments`),
      this.pages<GhComment>(`/pulls/${number}/comments`),
    ]);
    return [...comments, ...review]
      .map(noteFromGitHub)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async listMergedChangesSince(since: string): Promise<Change[]> {
    const page = await this.get<GitHubPull[]>(
      "/pulls?state=closed&sort=updated&direction=desc&per_page=100",
    );
    return page
      .filter((pr) => pr.merged_at && pr.merged_at > since)
      .map(changeFromGitHub);
  }

  /** GitHub has no creation filter, so this reads the newest page of 100. */
  async listChangesCreatedSince(since: string): Promise<Change[]> {
    const page = await this.get<GitHubPull[]>(
      "/pulls?state=all&sort=created&direction=desc&per_page=100",
    );
    return page
      .filter((pr) => pr.created_at && pr.created_at >= since)
      .map(changeFromGitHub);
  }

  async listChangesBySourceBranch(branch: string): Promise<Change[]> {
    const owner = (await this.fullName()).split("/")[0] ?? "";
    const head = encodeURIComponent(`${owner}:${branch}`);
    return (await this.pages<GitHubPull>(`/pulls?state=all&head=${head}`))
      .filter((pr) => pr.head.ref === branch)
      .map(changeFromGitHub);
  }

  async listChangesForCommit(sha: string): Promise<Change[]> {
    return (await this.get<GitHubPull[]>(`/commits/${sha}/pulls`)).map(
      changeFromGitHub,
    );
  }

  async listCommitsSince(opts: { ref: string; since: string }) {
    const commits = await this.pages<{
      sha: string;
      commit: { message: string };
      parents?: Array<{ sha: string }>;
    }>(
      `/commits?sha=${encodeURIComponent(opts.ref)}&since=${
        encodeURIComponent(opts.since)
      }`,
    );
    return commits.map((c) => ({
      sha: c.sha,
      title: firstLine(c.commit.message),
      parentShas: (c.parents ?? []).map((p) => p.sha),
    }));
  }

  async upsertLabel(label: {
    name: string;
    color: string;
    description: string;
  }): Promise<"created" | "updated"> {
    const name = toGitHubLabel(label.name);
    const body = {
      color: label.color.replace(/^#/, ""),
      description: label.description.slice(0, 100),
    };
    try {
      await this.send("PATCH", `/labels/${encodeURIComponent(name)}`, body);
      return "updated";
    } catch (error) {
      if (!(error instanceof GitHubRequestError) || error.status !== 404) {
        throw error;
      }
    }
    await this.send("POST", "/labels", { name, ...body });
    return "created";
  }

  async listOpenChangesByLabels(labels: readonly string[]): Promise<Change[]> {
    const numbers = new Set<number>();
    for (const label of labels) {
      const issues = await this.pages<{ number: number; pull_request?: unknown }>(
        `/issues?state=open&labels=${encodeURIComponent(toGitHubLabel(label))}`,
      );
      for (const issue of issues) {
        if (issue.pull_request) numbers.add(issue.number);
      }
    }
    const changes: Change[] = [];
    for (const number of [...numbers].sort((a, b) => a - b)) {
      changes.push(await this.getChange(number));
    }
    return changes;
  }

  async mergeChange(
    number: number,
    opts?: { sha?: string; whenChecksPass?: boolean },
  ): Promise<Change> {
    if (opts?.whenChecksPass) {
      // GitHub refuses auto-merge on a pull request that can merge now, so
      // merge first; a refusal (405 blocked, 422 checks pending) enables it.
      try {
        await this.send("PUT", `/pulls/${number}/merge`, {
          merge_method: "merge",
          ...(opts.sha ? { sha: opts.sha } : {}),
        });
        return await this.getChange(number);
      } catch (error) {
        if (
          !(error instanceof GitHubRequestError) ||
          (error.status !== 405 && error.status !== 422)
        ) throw error;
      }
      const pr = await this.getPull(number);
      if (!pr.node_id) throw new Error(`pull request #${number} has no node id`);
      await githubGraphql(
        this.call,
        "mutation($id: ID!, $oid: GitObjectID) { enablePullRequestAutoMerge(input: {pullRequestId: $id, mergeMethod: MERGE, expectedHeadOid: $oid}) { clientMutationId } }",
        { id: pr.node_id, oid: opts.sha ?? pr.head.sha ?? null },
      );
      return await this.getChange(number);
    }
    await this.send("PUT", `/pulls/${number}/merge`, {
      merge_method: "merge",
      ...(opts?.sha ? { sha: opts.sha } : {}),
    });
    return await this.getChange(number);
  }

  async listChangeDiffs(number: number): Promise<ChangeDiff[]> {
    const files = await this.pages<{
      filename: string;
      previous_filename?: string;
      status: string;
      patch?: string;
    }>(`/pulls/${number}/files`);
    return files.map((f) => ({
      oldPath: f.previous_filename ?? f.filename,
      newPath: f.filename,
      diff: f.patch ?? "",
      newFile: f.status === "added",
      deletedFile: f.status === "removed",
      renamedFile: f.status === "renamed",
    }));
  }

  /** Push permission, as GitHub reports it for a user's token. */
  async canWrite(): Promise<boolean> {
    return (await this.info()).permissions?.push === true;
  }

  async listCiRuns(number: number): Promise<CiRun[]> {
    const pr = await this.getPull(number);
    if (!pr.head.sha) return [];
    const res = await this.get<{ workflow_runs?: GhRun[] }>(
      `/actions/runs?head_sha=${pr.head.sha}&per_page=100`,
    );
    const run = combineRuns(res.workflow_runs ?? []);
    return run ? [run] : [];
  }

  async latestDefaultBranchPipeline(): Promise<CiRun | null> {
    const branch = await this.getDefaultBranch();
    if (!branch) return null;
    const res = await this.get<{ workflow_runs?: GhRun[] }>(
      `/actions/runs?branch=${encodeURIComponent(branch)}&per_page=1`,
    );
    const run = res.workflow_runs?.[0];
    if (!run) return null;
    return {
      id: run.id,
      status: ciStatus(run),
      ...(run.html_url ? { url: run.html_url } : {}),
    };
  }

  async readChangeContext(
    number: number,
    opts?: { patience?: ReadPatience },
  ): Promise<ChangeContext> {
    const read = async (): Promise<ChangeContext> => {
      const [pr, events, comments, review, reviews, commits] = await Promise.all([
        this.getPull(number),
        this.get<GhIssueEvent[]>(`/issues/${number}/events?per_page=100`),
        this.pages<GhComment>(`/issues/${number}/comments`),
        this.pages<GhComment>(`/pulls/${number}/comments`),
        this.pages<GhComment & { submitted_at?: string; state?: string }>(
          `/pulls/${number}/reviews`,
        ),
        this.get<Array<{
          sha: string;
          commit: { message: string; author?: { name?: string; date?: string } };
        }>>(`/pulls/${number}/commits?per_page=100`),
      ]);
      const labelEvents: LabelEventWithUser[] = labelEventsOf(events).map((e) => ({
        ...e,
        user: e.actor
          ? {
            ...(e.actor.login ? { username: e.actor.login } : {}),
            bot: e.actor.type === "Bot",
          }
          : null,
      })).map(({ actor: _actor, ...rest }) => rest);
      const notes: MrNote[] = [
        ...comments.map((c) => mrNote(c)),
        ...review.map((c) => mrNote(c, c.path ? `${c.path}:${c.line ?? c.original_line ?? ""}`.replace(/:$/, "") : undefined)),
        ...reviews
          .filter((r) => (r.body ?? "").trim() !== "")
          .map((r) => mrNote({ ...r, created_at: r.submitted_at ?? r.created_at })),
      ].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      const mrCommits: MrCommit[] = commits.map((c) => ({
        shortId: c.sha.slice(0, 8),
        title: firstLine(c.commit.message),
        authoredDate: c.commit.author?.date ?? "",
        authorName: c.commit.author?.name ?? "",
      })).reverse();
      return {
        labelEvents,
        mr: {
          title: pr.title,
          labels: fromGitHubLabels(pr.labels),
          description: pr.body ?? "",
          webUrl: pr.html_url,
          sourceBranch: pr.head.ref,
          targetBranch: pr.base.ref,
        },
        notes,
        commits: mrCommits,
      };
    };
    return opts?.patience ? await withRetry(read, opts.patience) : await read();
  }

  async listLabelEvents(number: number): Promise<LabelEvent[]> {
    const events = await this.pages<GhIssueEvent>(`/issues/${number}/events`);
    return labelEventsOf(events).map(({ actor: _actor, ...rest }) => rest);
  }

  async addChangeNote(number: number, body: string): Promise<{ id: number }> {
    const res = await this.send<{ id: number }>(
      "POST",
      `/issues/${number}/comments`,
      { body: gitHubLabelsInText(body) },
    );
    return { id: res.id };
  }

  private reactionsPath(target: ReactionTarget): string {
    return target.noteId != null
      ? `/issues/comments/${target.noteId}/reactions`
      : `/issues/${target.change}/reactions`;
  }

  async listReactions(target: ReactionTarget) {
    const rows = await this.pages<{ content: string; user?: GhUser | null }>(
      this.reactionsPath(target),
    );
    return rows.map((r) => {
      const user = actor(r.user);
      return {
        name: REACTION_NAMES[r.content] ?? r.content,
        ...(user ? { user } : {}),
      };
    });
  }

  async addReaction(
    target: ReactionTarget & { name: string },
  ): Promise<{ duplicate: boolean }> {
    const content = REACTIONS[target.name] ?? target.name;
    const res = await githubFetch(this.call, {
      method: "POST",
      path: `${this.prefix}${this.reactionsPath(target)}`,
      body: { content },
    });
    // 200 answers a reaction this identity had already given; 201 a new one.
    return { duplicate: res.status === 200 };
  }

  async addCommitComment(sha: string, body: string): Promise<{ id?: number }> {
    const res = await this.send<{ id?: number }>(
      "POST",
      `/commits/${sha}/comments`,
      { body },
    );
    return res.id !== undefined ? { id: res.id } : {};
  }

  async setCommitCheck(check: CommitCheck): Promise<void> {
    await this.send("POST", `/statuses/${check.sha}`, {
      state: check.state,
      context: check.name,
      ...(check.description ? { description: check.description.slice(0, 140) } : {}),
      ...(check.url ? { target_url: check.url } : {}),
    });
  }

  /**
   * GitHub has no attachment API for apps. The file is committed to the
   * upload branch and linked from there; anyone who can read the repository
   * can see it.
   */
  async uploadFile(path: string): Promise<{ markdown: string }> {
    const bytes = await readFile(path);
    const name = basename(path);
    const target = `uploads/${Date.now().toString(36)}-${name}`;
    const branch = this.uploadBranch;
    await this.ensureOrphanBranch(branch);
    await this.send("PUT", `/contents/${enc(target)}`, {
      message: `upload ${name}`,
      content: bytes.toString("base64"),
      branch,
    });
    const url = `${GITHUB_WEB_URL}/${await this.fullName()}/blob/${branch}/${enc(target)}?raw=true`;
    const image = /\.(png|jpe?g|gif|webp|svg)$/i.test(name);
    return { markdown: `${image ? "!" : ""}[${name}](${url})` };
  }

  private async ensureOrphanBranch(branch: string): Promise<void> {
    try {
      await this.get(`/git/ref/heads/${enc(branch)}`);
      return;
    } catch (error) {
      if (!(error instanceof GitHubRequestError) || error.status !== 404) {
        throw error;
      }
    }
    const tree = await this.send<{ sha: string }>("POST", "/git/trees", {
      tree: [{
        path: "README.md",
        mode: "100644",
        type: "blob",
        content: "Files agency attached to comments.\n",
      }],
    });
    const commit = await this.send<{ sha: string }>("POST", "/git/commits", {
      message: "agency uploads",
      tree: tree.sha,
      parents: [],
    });
    await this.createRef(branch, commit.sha);
  }

  async getIssue(number: number): Promise<Issue> {
    const issue = await this.get<{
      number: number;
      title?: string;
      body?: string | null;
      state?: string;
      html_url?: string;
    }>(`/issues/${number}`);
    return {
      number: issue.number,
      title: issue.title ?? "",
      description: issue.body ?? "",
      state: issue.state === "closed" ? "closed" : "open",
      url: issue.html_url ?? "",
    };
  }

  async addIssueNote(number: number, body: string): Promise<{ id?: number }> {
    // An issue and a pull request share GitHub's comment thread.
    return await this.addChangeNote(number, body);
  }

  async updateIssue(number: number, patch: IssuePatch): Promise<void> {
    const body: Record<string, unknown> = {};
    if (patch.title !== undefined) body.title = patch.title;
    if (patch.description !== undefined) body.body = patch.description;
    if (patch.state !== undefined) body.state = patch.state;
    if (Object.keys(body).length === 0) return;
    await this.send("PATCH", `/issues/${number}`, body);
  }

  async listTree(path: string, ref: string) {
    let res: { tree?: Array<{ path: string; type: string }> };
    try {
      res = await this.get(`/git/trees/${encodeURIComponent(ref)}?recursive=1`);
    } catch (error) {
      if (error instanceof GitHubRequestError && error.status === 404) return [];
      throw error;
    }
    const prefix = path.replace(/^\/+|\/+$/g, "");
    return (res.tree ?? [])
      .filter((e) => !prefix || e.path.startsWith(`${prefix}/`))
      .map((e) => ({
        path: e.path,
        type: e.type,
        name: e.path.slice(e.path.lastIndexOf("/") + 1),
      }));
  }

  /** GitHub lists at most 300 files in a comparison. */
  async compareCommits(from: string, to: string) {
    const res = await this.get<{
      files?: Array<{ filename: string; previous_filename?: string }>;
    }>(`/compare/${encodeURIComponent(from)}...${encodeURIComponent(to)}?per_page=100`);
    const files = res.files ?? [];
    const paths = [...new Set(files.flatMap((f) =>
      f.previous_filename ? [f.previous_filename, f.filename] : [f.filename]
    ))];
    const truncated = files.length >= 300;
    return {
      paths,
      truncated,
      ...(truncated ? { truncationReason: "GitHub lists at most 300 files" } : {}),
    };
  }

  async getFile(path: string, ref: string): Promise<string | null> {
    try {
      return await githubRequest<string>(this.call, {
        path: `${this.prefix}/contents/${enc(path)}?ref=${encodeURIComponent(ref)}`,
        accept: "application/vnd.github.raw",
      });
    } catch (error) {
      if (error instanceof GitHubRequestError && error.status === 404) return null;
      throw error;
    }
  }

  private async createRef(branch: string, sha: string): Promise<void> {
    try {
      await this.send("POST", "/git/refs", { ref: `refs/heads/${branch}`, sha });
    } catch (error) {
      if (
        error instanceof GitHubRequestError && error.status === 422 &&
        /already exists/i.test(error.message)
      ) return;
      throw error;
    }
  }

  async createBranch(branch: string, ref: string): Promise<void> {
    const commit = await this.get<{ sha: string }>(
      `/commits/${encodeURIComponent(ref)}`,
    );
    await this.createRef(branch, commit.sha);
  }

  /** One commit on `branch` through the Git data API. */
  async commitFiles(input: CommitInput): Promise<void> {
    const ref = await this.get<{ object: { sha: string } }>(
      `/git/ref/heads/${enc(input.branch)}`,
    );
    const parent = await this.get<{ tree: { sha: string } }>(
      `/git/commits/${ref.object.sha}`,
    );
    const tree = await this.send<{ sha: string }>("POST", "/git/trees", {
      base_tree: parent.tree.sha,
      tree: input.actions.map((a) =>
        a.action === "delete"
          ? { path: a.filePath, mode: "100644", type: "blob", sha: null }
          : { path: a.filePath, mode: "100644", type: "blob", content: a.content ?? "" }
      ),
    });
    const author = input.authorName && input.authorEmail
      ? { author: { name: input.authorName, email: input.authorEmail } }
      : {};
    const commit = await this.send<{ sha: string }>("POST", "/git/commits", {
      message: input.commitMessage,
      tree: tree.sha,
      parents: [ref.object.sha],
      ...author,
    });
    await this.send("PATCH", `/git/refs/heads/${enc(input.branch)}`, {
      sha: commit.sha,
    });
  }
}

function mrNote(c: GhComment, location?: string): MrNote {
  return {
    id: c.id,
    body: c.body ?? "",
    createdAt: c.created_at,
    ...(c.user?.login ? { author: c.user.login } : {}),
    system: false,
    ...(location ? { location } : {}),
  };
}

function labelEventsOf(
  events: GhIssueEvent[],
): Array<LabelEvent & { actor?: GhUser | null }> {
  return events
    .filter((e) =>
      (e.event === "labeled" || e.event === "unlabeled") && e.label?.name
    )
    .map((e) => ({
      action: e.event === "labeled" ? "add" as const : "remove" as const,
      label: fromGitHubLabel(e.label!.name!),
      createdAt: e.created_at,
      actor: e.actor ?? null,
    }));
}

export function gitHubForge(config: GitHubForgeConfig): GitHubForge {
  return new GitHubForge(config);
}
