import { readFile } from "node:fs/promises";
import { basename, extname } from "node:path";
import {
  attemptsSuffix,
  GitLabRequestError,
  gitlabFetch,
  gitlabPages,
  gitlabRead,
  gitlabRequest,
  responseAttempts,
  type GitLabCall,
} from "./http.ts";
import { type ReportReadRetry, scrubToken } from "./report-read.ts";
import type { LabelEvent } from "./mr-history.ts";
import {
  readMrContext,
  readMrLabelEvents,
  type MrContext,
  type MrContextPatience,
} from "./mr-context.ts";
import { toLabelEvent } from "./mr-context-rows.ts";

/**
 * The page size a suffix that names none would be read as. Every suffix here
 * asks `per_page=100`; `pages()` reads the number out of the query itself, so
 * this is the fallback rather than a second copy to keep in step.
 */
const DEFAULT_PAGE_SIZE = 100;

/** The diff list length at which a compare response may have been capped. */
const COMPARE_DIFF_CAP = 1000;

/** GitLab omits `labels` on an MR with none; every client read returns a list. */
function withLabels(mr: GitLabMr): GitLabMr {
  return { ...mr, labels: mr.labels ?? [] };
}

export type GitLabClientConfig = {
  apiUrl: string;
  projectId: string;
  token: string;
  /**
   * How `token` is presented. Agents hold PATs (`private-token`); the console
   * holds the signed-in person's OAuth token, which GitLab only accepts as a
   * bearer token.
   */
  authScheme?: "private-token" | "bearer";
  /** Inject a fake/retrying fetch in tests or callers. */
  fetchFn?: typeof fetch;
  /**
   * Retry policy for a nightly report's reads; absent means one attempt. Only
   * GET requests use it, so a write is never attempted twice.
   */
  retry?: ReportReadRetry;
};

export type GitLabMr = {
  /** Global GitLab MR id (unique across the instance). */
  id: number;
  /** Project-scoped MR number (!N). */
  iid: number;
  title: string;
  description?: string | null;
  state: string;
  /** Who opened it: `mr_update_description` checks a named iid against it. */
  author?: { id?: number; username?: string; name?: string };
  labels: string[];
  draft: boolean;
  web_url: string;
  source_branch: string;
  target_branch: string;
  merge_commit_sha?: string | null;
  sha?: string;
  has_conflicts?: boolean;
  /**
   * When this merge request merged, as the host recorded it; null until it
   * merges. The nightly count reads this rather than `updated_at`, which moves
   * for a description rewrite too.
   */
  merged_at?: string | null;
  /** When this merge request closed without merging; null unless it did. */
  closed_at?: string | null;
  /**
   * GitLab 15.6+ merge status: `mergeable`, `conflict`, `checking`, `blocked`,
   * `pipeline`, `not_approved`, `draft`, `ci_must_pass`, … Absent on hosts old
   * enough to predate it, which the stalled-merge report reads as "unknown".
   */
  detailed_merge_status?: string | null;
};

/**
 * One page-bounded walk of a project merge-request listing.
 *
 * `truncated` is the difference between a count and a lower bound: the walk
 * ended at its page budget with rows still behind it, so a caller that counts
 * `items` must say so and subtract no more than it read.
 */
export type GitLabMrWindow = {
  items: GitLabMr[];
  /** Pages the walk read. */
  pages: number;
  /** True when the page budget ended the walk before the listing did. */
  truncated: boolean;
};

export type GitLabNote = {
  id: number;
  body: string;
  /** GitLab's own activity notes (label changes, approvals, commits). */
  system: boolean;
  created_at: string;
  author?: { id?: number; username?: string; name?: string };
};

export type GitLabPipeline = {
  id: number;
  status: string;
  source?: string;
  /** The commit it ran on. */
  sha?: string;
  web_url?: string;
};

/** One CI job, as the pipeline-jobs, retry and play endpoints return it. */
export type GitLabJob = {
  id: number;
  name: string;
  status: string;
  web_url?: string;
};

/**
 * One project upload, as GitLab returns it.
 *
 * `markdown` is the ready-to-post image tag; `full_path` is the project-relative
 * URL (`/uploads/<secret>/<name>`). Callers use `markdown` so the alt text and
 * the URL stay GitLab's spelling.
 */
export type GitLabUpload = {
  alt: string;
  url: string;
  full_path: string;
  markdown: string;
};

/**
 * MIME types for the screenshots and recordings an agent publishes on an MR.
 * GitLab plays the video types inline; a `.cast` (asciinema) becomes a link.
 */
const UPLOAD_CONTENT_TYPES: Record<string, string> = {
  ".cast": "application/x-asciicast",
  ".gif": "image/gif",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".mp4": "video/mp4",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".webm": "video/webm",
  ".webp": "image/webp",
};

/** One emoji award as GitLab returns it. */
export type GitLabAward = {
  id?: number;
  name: string;
  user?: { id?: number; username?: string; name?: string };
};

/** Awards hang off an MR, or off one of its notes. */
function awardEmojiPath(mrIid: number, noteId?: number): string {
  return noteId != null
    ? `/merge_requests/${mrIid}/notes/${noteId}/award_emoji`
    : `/merge_requests/${mrIid}/award_emoji`;
}

/** Human-readable award target for error and log lines. */
function awardTargetLabel(
  input: { mrIid: number; noteId?: number },
): string {
  return input.noteId != null
    ? `!${input.mrIid} note ${input.noteId}`
    : `!${input.mrIid}`;
}

/**
 * Strip GitLab's draft title prefix so undraft actually clears the flag.
 *
 * GitLab documents `Draft:`, `[Draft]`, and `(Draft)` at the start of a title,
 * plus the legacy `WIP:`; all four are case-insensitive. The push sync also
 * uses this to compare titles and to keep a draft marker on a title it writes.
 */
export function undraftTitle(title: string): string {
  return title.replace(/^(?:draft:|wip:|\[draft\]|\(draft\))\s*/i, "");
}

/**
 * Hook body for `ensureProjectWebhook`. Exported because the create (POST) and
 * the update (PUT) path share it verbatim — a future refactor that builds the
 * update body separately would silently drop a newly added event from every
 * already-registered hook, so the tests assert the same keys twice.
 *
 * `pipeline_events` is what lets the relay prompt a subscribed operator on a
 * pipeline result (the store and the branch landed with the operator
 * subscriptions epic).
 */
export function webhookBody(input: {
  url: string;
  token?: string;
}): Record<string, unknown> {
  return {
    url: input.url,
    token: input.token,
    push_events: true,
    issues_events: true,
    merge_requests_events: true,
    note_events: true,
    pipeline_events: true,
    enable_ssl_verification: true,
  };
}

type GitLabIssueDetail = {
  iid: number;
  title?: string;
  description?: string | null;
  state?: string;
  web_url?: string;
};

/**
 * Minimal GitLab REST helper for agency tools and CI.
 */
export class GitLabClient {
  private readonly config: GitLabClientConfig;
  private readonly fetchFn: typeof fetch;

  constructor(config: GitLabClientConfig) {
    this.config = config;
    this.fetchFn = config.fetchFn ?? fetch;
  }

  /**
   * The one place this class turns its config into a request's call shape.
   *
   * Every request below starts here, so the instance base, the credential and
   * the way that credential is presented are read once. `authScheme` matters:
   * the per-user console client holds an OAuth token, which GitLab only accepts
   * as a bearer, and a request that skipped this kept sending `PRIVATE-TOKEN`.
   */
  private call(): GitLabCall {
    return {
      apiUrl: this.config.apiUrl,
      token: this.config.token,
      authScheme: this.config.authScheme ?? "private-token",
      fetchFn: this.fetchFn,
      ...(this.config.retry ? { retry: this.config.retry } : {}),
    };
  }

  private projectPath(suffix: string): string {
    return `/projects/${encodeURIComponent(this.config.projectId)}${suffix}`;
  }

  private request<T>(
    method: string,
    suffix: string,
    opts: {
      body?: unknown;
      error: string;
      allowStatus?: readonly number[];
      parse?: "json" | "none";
    },
  ): Promise<T | null> {
    return gitlabRequest<T>({
      ...this.call(),
      path: this.projectPath(suffix),
      method,
      ...opts,
    });
  }

  /**
   * Every page of one project-relative listing, through the shared walk.
   *
   * `suffix` is the path and query without `page`; the walk appends it. The
   * page size comes out of that query, so a listing that asks for a different
   * `per_page` is walked at the size it asked for.
   *
   * `allowStatus` ends the walk and returns what was read — for a listing whose
   * "no such path" is an ordinary empty answer (a tree read on a fresh branch).
   * `pages` counts the pages read, so a caller can say how much it looked at,
   * and `maxPages` bounds the walk — `truncated` then says the bound, not the
   * listing, ended it.
   */
  private async pages<T>(
    suffix: string,
    opts: {
      error: string;
      allowStatus?: readonly number[];
      maxPages?: number;
    },
  ): Promise<{ items: T[]; pages: number; truncated: boolean }> {
    return await gitlabPages<T>({
      ...this.call(),
      path: this.projectPath(suffix),
      // The size is the one the suffix actually asks for, so the query and the
      // walk's short-batch rule cannot drift apart.
      pageSize: Number(/[?&]per_page=(\d+)/.exec(suffix)?.[1] ?? DEFAULT_PAGE_SIZE),
      ...opts,
    });
  }

  /**
   * Label events on an MR, tool-facing: the same rows the wake reads, with the
   * actor projected away.
   *
   * The row and its filter live in `./mr-context-rows.ts` and the read in
   * `./mr-context.ts`, so the tools, the console and the wake cannot disagree
   * about who wrote a label event — a new field on that row is one edit. No
   * patience is passed: a tool read fails fast, and this client never retries.
   */
  async fetchMrLabelEvents(mrIid: number): Promise<LabelEvent[]> {
    const rows = await readMrLabelEvents({
      ...this.call(),
      projectId: this.config.projectId,
      mrIid,
    });
    return rows.map(toLabelEvent);
  }

  /**
   * One merge request's wake context (label events, snapshot, notes,
   * commits), read with `patience` when given, else once.
   */
  readMrContext(
    mrIid: number,
    patience?: MrContextPatience,
  ): Promise<MrContext> {
    return readMrContext({
      apiUrl: this.config.apiUrl,
      token: this.config.token,
      ...(this.config.authScheme ? { authScheme: this.config.authScheme } : {}),
      projectId: this.config.projectId,
      mrIid,
      fetchFn: this.fetchFn,
      ...(patience ? { patience } : {}),
      ...(this.config.retry ? { retry: this.config.retry } : {}),
    });
  }

  async getMergeRequest(mrIid: number): Promise<GitLabMr> {
    const mr = await this.request<GitLabMr & { labels?: string[] }>(
      "GET",
      `/merge_requests/${mrIid}`,
      { error: `get MR !${mrIid}` },
    );
    return withLabels(mr!);
  }

  /**
   * Paths changed between two commits, from GitLab's compare read.
   *
   * Push sync cannot use the webhook's `commits` list: GitLab truncates it at
   * 20 commits, and a mirror file changed earlier in a large push would look
   * untouched. The compare read can itself hit a timeout or cap its diff list,
   * so a result that reports either is marked truncated and the caller writes
   * nothing rather than projecting from an incomplete path list.
   */
  async compareChanges(from: string, to: string): Promise<{
    paths: string[];
    truncated: boolean;
    truncationReason?: string;
  }> {
    const label = `compare ${from.slice(0, 8)}..${to.slice(0, 8)}`;
    const data = await this.request<{
      diffs?: Array<{ old_path?: string; new_path?: string }>;
      compare_timeout?: boolean;
      overflow?: boolean;
      truncated?: boolean;
      has_more?: boolean;
    }>(
      "GET",
      `/repository/compare?from=${encodeURIComponent(from)}&to=${
        encodeURIComponent(to)
      }`,
      { error: label },
    );
    if (!data || !Array.isArray(data.diffs)) {
      throw new GitLabRequestError(`${label}: response has no diffs`, 0);
    }
    const reasons: string[] = [];
    if (data.compare_timeout === true) reasons.push("compare_timeout");
    if (data.overflow === true) reasons.push("overflow");
    if (data.truncated === true) reasons.push("truncated");
    if (data.has_more === true) reasons.push("has_more");
    // GitLab caps a compare diff list; a response that filled the cap may omit
    // changed files, so treat it as truncated rather than complete.
    if (data.diffs.length >= COMPARE_DIFF_CAP) reasons.push("file_limit");
    const paths = new Set<string>();
    for (const diff of data.diffs) {
      if (typeof diff.old_path === "string" && diff.old_path) {
        paths.add(diff.old_path);
      }
      if (typeof diff.new_path === "string" && diff.new_path) {
        paths.add(diff.new_path);
      }
    }
    const truncated = reasons.length > 0;
    return {
      paths: [...paths],
      truncated,
      ...(truncated ? { truncationReason: reasons.join(",") } : {}),
    };
  }

  async updateMergeRequest(
    mrIid: number,
    body: Record<string, unknown>,
  ): Promise<GitLabMr> {
    return await this.request<GitLabMr>("PUT", `/merge_requests/${mrIid}`, {
      body,
      error: `update MR !${mrIid}`,
    }) as GitLabMr;
  }

  async createCommitComment(
    sha: string,
    body: string,
  ): Promise<{ id?: number; note?: string }> {
    return await this.request<{ id?: number; note?: string }>(
      "POST",
      `/repository/commits/${encodeURIComponent(sha)}/comments`,
      { body: { note: body }, error: `create comment on ${sha.slice(0, 12)}` },
    ) as { id?: number; note?: string };
  }

  /** Set a commit status (`pending`, `running`, `success`, `failed`, `canceled`). */
  async setCommitStatus(
    sha: string,
    status: { state: string; name: string; description?: string; targetUrl?: string },
  ): Promise<void> {
    await this.request(
      "POST",
      `/statuses/${encodeURIComponent(sha)}`,
      {
        body: {
          state: status.state,
          name: status.name,
          ...(status.description ? { description: status.description.slice(0, 255) } : {}),
          ...(status.targetUrl ? { target_url: status.targetUrl } : {}),
        },
        error: `set status ${status.name} on ${sha.slice(0, 12)}`,
      },
    );
  }

  /** Every note on an MR, oldest first, all pages. */
  async listMrNotes(mrIid: number): Promise<GitLabNote[]> {
    const { items } = await this.pages<GitLabNote>(
      `/merge_requests/${mrIid}/notes?sort=asc&order_by=created_at&per_page=100`,
      { error: `list notes on !${mrIid}` },
    );
    return items;
  }

  /**
   * Notes created at or after `since` (an ISO timestamp), newest first.
   *
   * The nightly report asks, per candidate, whether the role its status label
   * names wrote anything since that label arrived — and a busy thread runs to
   * hundreds of notes. Newest-first order is what bounds the walk: the first
   * note older than `since` ends it, and everything after it is older still by
   * construction. Stopping early therefore only happens once every newer note
   * has been read, so an empty answer means "there is no such note" rather than
   * "the read gave up". Timestamps are compared as times, not as strings, so a
   * host that formats `created_at` with different sub-second precision cannot
   * decide the boundary by accident.
   *
   * The request is the shared one; only the loop is this method's, because its
   * end is a time boundary and a page count cannot express that.
   */
  async listMrNotesSince(mrIid: number, since: string): Promise<GitLabNote[]> {
    const boundary = Date.parse(since);
    const notes: GitLabNote[] = [];
    let page = 1;
    for (;;) {
      const read = await gitlabRead({
        ...this.call(),
        path: this.projectPath(
          `/merge_requests/${mrIid}/notes?sort=desc&order_by=created_at` +
            `&per_page=100&page=${page}`,
        ),
        error: `list notes on !${mrIid}`,
      }, async (res) => {
        if (!res.ok) {
          const text = scrubToken(await res.text(), this.config.token);
          throw new Error(
            `list notes on !${mrIid}: ${res.status} ${text}${
              attemptsSuffix(responseAttempts(res))
            }`,
          );
        }
        return {
          notes: await res.json() as GitLabNote[],
          next: Number(res.headers.get("x-next-page")),
        };
      });
      let reachedOlder = false;
      for (const note of read.notes) {
        const at = Date.parse(note.created_at);
        if (!Number.isFinite(at) || at < boundary) {
          reachedOlder = true;
          break;
        }
        notes.push(note);
      }
      if (reachedOlder) break;
      if (!Number.isFinite(read.next) || read.next < 1) break;
      page = read.next;
    }
    return notes;
  }

  async createMrNote(mrIid: number, body: string): Promise<{ id: number }> {
    return await this.request<{ id: number }>(
      "POST",
      `/merge_requests/${mrIid}/notes`,
      { body: { body }, error: `create note on !${mrIid}` },
    ) as { id: number };
  }

  /**
   * Upload a local file to the project, so an MR note can show it inline.
   *
   * GitLab's uploads endpoint takes multipart form data and answers with a
   * `markdown` image tag whose relative `/uploads/...` URL renders on an MR.
   * The caller passes a path the session can read; the file name is what GitLab
   * records, and the extension picks the MIME type.
   */
  async uploadFile(filePath: string): Promise<GitLabUpload> {
    const name = basename(filePath);
    const contents = await readFile(filePath);
    const contentType = UPLOAD_CONTENT_TYPES[extname(name).toLowerCase()] ??
      "application/octet-stream";
    const form = new FormData();
    form.append("file", new Blob([contents], { type: contentType }), name);
    return await this.request<GitLabUpload>("POST", "/uploads", {
      body: form,
      error: `upload ${name}`,
    }) as GitLabUpload;
  }

  /**
   * Emoji awards on an MR, or on one of its notes when `noteId` is given.
   *
   * The wake markers read this before casting, so the read is part of the
   * award path rather than a convenience: "✅ is already there" is what keeps a
   * duplicated wake from downgrading a finished run back to 👀.
   */
  async listAwardEmoji(
    input: { mrIid: number; noteId?: number },
  ): Promise<GitLabAward[]> {
    const { items } = await this.pages<GitLabAward>(
      `${awardEmojiPath(input.mrIid, input.noteId)}?per_page=100`,
      { error: `list award emoji on ${awardTargetLabel(input)}` },
    );
    return items;
  }

  /**
   * Add one emoji award to an MR or one of its notes.
   *
   * GitLab answers a repeat award with `400 {"message":{"name":["has already
   * been taken"]}}` — the same state the caller wanted, so it is reported as
   * `duplicate` instead of thrown. Every other failure throws with the status
   * and the response body; the token never enters the message.
   */
  async awardEmoji(
    input: { mrIid: number; name: string; noteId?: number },
  ): Promise<{ duplicate: boolean }> {
    // The raw response, not `gitlabRequest`: a repeat award is a `400` whose
    // body says which failure it is, and only the response carries it.
    const res = await gitlabFetch({
      ...this.call(),
      method: "POST",
      path: this.projectPath(awardEmojiPath(input.mrIid, input.noteId)),
      body: { name: input.name },
    });
    if (res.ok) return { duplicate: false };
    const body = await res.text();
    if (res.status === 400 && /already been taken|already awarded/i.test(body)) {
      return { duplicate: true };
    }
    throw new Error(
      `award ${input.name} on ${awardTargetLabel(input)}: ${res.status} ${body}`
        .trim(),
    );
  }

  async createMergeRequest(input: {
    sourceBranch: string;
    targetBranch: string;
    title: string;
    description?: string;
    labels?: string[];
    draft?: boolean;
  }): Promise<GitLabMr> {
    return await this.request<GitLabMr>("POST", `/merge_requests`, {
      body: {
        source_branch: input.sourceBranch,
        target_branch: input.targetBranch,
        title: input.draft ? `Draft: ${input.title}` : input.title,
        description: input.description ?? "",
        labels: (input.labels ?? []).join(","),
        // GitLab 16+: draft boolean; title prefix also works on older.
        draft: input.draft ?? true,
      },
      error: "create MR",
    }) as GitLabMr;
  }

  async createBranch(branch: string, ref: string): Promise<void> {
    // 400/409 = already exists — ok.
    await this.request("POST", `/repository/branches`, {
      body: { branch, ref },
      allowStatus: [400, 409],
      parse: "none",
      error: `create branch ${branch}`,
    });
  }

  async commitFiles(input: {
    branch: string;
    commitMessage: string;
    actions: Array<{
      action: "create" | "update" | "delete";
      filePath: string;
      content?: string;
    }>;
    authorName?: string;
    authorEmail?: string;
  }): Promise<void> {
    const payload: Record<string, unknown> = {
      branch: input.branch,
      commit_message: input.commitMessage,
      actions: input.actions.map((a) => ({
        action: a.action,
        file_path: a.filePath,
        content: a.content,
      })),
    };
    const authorName = input.authorName || process.env.GIT_AUTHOR_NAME;
    const authorEmail = input.authorEmail || process.env.GIT_AUTHOR_EMAIL;
    if (authorName) payload.author_name = authorName;
    if (authorEmail) payload.author_email = authorEmail;
    await this.request("POST", `/repository/commits`, {
      body: payload,
      parse: "none",
      error: `commit on ${input.branch}`,
    });
  }

  async listTree(
    path: string,
    ref: string,
  ): Promise<Array<{ path: string; type: string; name?: string }>> {
    // A missing path is an ordinary empty answer: a branch with no `.slopkit/`
    // yet, or a tree read before the first push.
    const { items } = await this.pages<
      { path: string; type: string; name?: string }
    >(
      `/repository/tree?path=${encodeURIComponent(path)}` +
        `&ref=${encodeURIComponent(ref)}&recursive=true&per_page=100`,
      { error: `list tree ${path}`, allowStatus: [404] },
    );
    return items;
  }

  async getIssue(issueIid: number): Promise<GitLabIssueDetail> {
    return await this.request<GitLabIssueDetail>("GET", `/issues/${issueIid}`, {
      error: `read issue #${issueIid}`,
    }) as GitLabIssueDetail;
  }

  async updateIssue(
    issueIid: number,
    body: Record<string, unknown>,
  ): Promise<{ iid: number }> {
    return await this.request<{ iid: number }>("PUT", `/issues/${issueIid}`, {
      body,
      error: `update issue #${issueIid}`,
    }) as { iid: number };
  }

  /**
   * Create a project label if it is missing. Exists only because GitLab drops
   * unknown labels silently when applied to an issue: the report labels the
   * issue it maintains and finds it by that label, and a dropped label would
   * make every run think no issue was open.
   */
  async ensureLabel(
    name: string,
    color: string,
    description?: string,
  ): Promise<void> {
    // A missing label is the ordinary answer, not a failure: 404 ends the read
    // with null and the create below runs. Any other status throws.
    const existing = await this.request<{ name: string }>(
      "GET",
      `/labels/${encodeURIComponent(name)}`,
      { allowStatus: [404], error: `get label ${name}` },
    );
    if (existing) return;
    // 409 is a concurrent create by the previous run's sibling job.
    await this.request("POST", `/labels`, {
      body: { name, color, ...(description ? { description } : {}) },
      allowStatus: [409],
      parse: "none",
      error: `create label ${name}`,
    });
  }

  /**
   * Open issues carrying any of `labels`, newest first.
   *
   * The stalled-merge report keeps exactly one open issue and finds it by
   * label rather than by title, so retitling it by hand does not spawn a
   * duplicate on the next run.
   */
  async listOpenIssuesByLabels(
    labels: readonly string[],
  ): Promise<Array<{ iid: number; description: string | null }>> {
    if (labels.length === 0) return [];
    const query = labels.map((label) => encodeURIComponent(label)).join(",");
    const { items } = await this.pages<
      { iid: number; description?: string | null }
    >(
      `/issues?state=opened&labels=${query}&per_page=100` +
        `&order_by=created_at&sort=desc`,
      { error: "list open issues" },
    );
    return items.map((issue) => ({
      iid: issue.iid,
      description: issue.description ?? null,
    }));
  }

  /**
   * Create an issue. `labels` are sent as a comma-joined list — GitLab drops
   * unknown labels silently, so the caller's labels must already exist (the
   * report creates its own on first use).
   */
  async createIssue(input: {
    title: string;
    description: string;
    labels?: readonly string[];
  }): Promise<{ iid: number; web_url?: string }> {
    return await this.request<{ iid: number; web_url?: string }>(
      "POST",
      `/issues`,
      {
        body: {
          title: input.title,
          description: input.description,
          labels: (input.labels ?? []).join(","),
        },
        error: "create issue",
      },
    ) as { iid: number; web_url?: string };
  }

  async createIssueNote(
    issueIid: number,
    body: string,
  ): Promise<{ id?: number }> {
    return await this.request<{ id?: number }>(
      "POST",
      `/issues/${issueIid}/notes`,
      { body: { body }, error: `create note on #${issueIid}` },
    ) as { id?: number };
  }

  /** Every member who can see this project — human or bot — as usernames. */
  async listProjectMemberUsernames(): Promise<string[]> {
    const { items } = await this.pages<{ username?: string; state?: string }>(
      `/members/all?per_page=100`,
      { error: "list members" },
    );
    return items
      .filter((member) => member.username && member.state === "active")
      .map((member) => member.username!);
  }

  async getFile(
    filePath: string,
    ref: string,
  ): Promise<string | null> {
    const data = await this.request<{ content: string; encoding: string }>(
      "GET",
      `/repository/files/${encodeURIComponent(filePath)}?ref=${
        encodeURIComponent(ref)
      }`,
      { allowStatus: [404], error: `get file ${filePath}` },
    );
    if (!data) return null;
    if (data.encoding === "base64") {
      return Buffer.from(data.content, "base64").toString("utf8");
    }
    return data.content;
  }

  /**
   * Open merge requests for this project, all pages.
   *
   * Unlike the rest of this client the caller is often the whole project, not
   * one MR (the stalled-merge report), so it walks every page rather than
   * taking one.
   *
   * `with_merge_status_recheck` is not optional here. Without it GitLab returns
   * `detailed_merge_status: "unchecked"` for MRs on the **first page** of a
   * listing — the page every caller reads — so a real `conflict` is invisible
   * unless `has_conflicts` happens to be true. It costs a merge-ref recompute
   * per MR, which is the price of the status being worth reading; a single-MR
   * GET recomputes anyway, so the list and the GET now agree.
   */
  async listOpenMergeRequests(
    state: "opened" | "all" = "opened",
  ): Promise<GitLabMr[]> {
    // Deliberately no `with_labels_details`: that would return label objects,
    // and every caller here filters on label *names*. Adding it later would
    // silently empty those filters.
    const { items } = await this.pages<GitLabMr>(
      `/merge_requests?state=${state}&per_page=100` +
        `&with_merge_status_recheck=true`,
      { error: "list open MRs" },
    );
    return items.map(withLabels);
  }

  /**
   * Merge requests merged at or after `since`, newest merge first, bounded.
   *
   * `merged_after` is the host's documented merge-date filter — "merged on or
   * after the given date and time" — so the count and the names a reader checks
   * it against come out of one listing. `order_by=merged_at&sort=desc` puts the
   * newest merge first, where a bounded read still sees the events most likely
   * to matter. `maxPages` is required rather than defaulted: a walk that
   * silently stopped short is the failure this read exists to avoid, so a
   * caller states its ceiling and reads `truncated`.
   */
  async listMergeRequestsMergedSince(opts: {
    since: string;
    maxPages: number;
  }): Promise<GitLabMrWindow> {
    return await this.mrWindow(
      `/merge_requests?state=merged` +
        `&merged_after=${encodeURIComponent(opts.since)}` +
        `&order_by=merged_at&sort=desc&per_page=100`,
      { maxPages: opts.maxPages, error: "list merged MRs" },
    );
  }

  /**
   * Closed merge requests whose records changed at or after `changedSince`,
   * bounded — candidates, not closures.
   *
   * The host has no close-date filter, so this read cannot answer "closed since"
   * and does not pretend to: the caller keeps the rows whose own `closed_at` is
   * inside its window. The page budget (`maxPages`, required for the same reason
   * as the merge read) is what makes a short answer a stated lower bound instead
   * of an undercount.
   */
  async listClosedMergeRequestCandidates(opts: {
    changedSince: string;
    maxPages: number;
  }): Promise<GitLabMrWindow> {
    return await this.mrWindow(
      `/merge_requests?state=closed` +
        `&updated_after=${encodeURIComponent(opts.changedSince)}` +
        `&order_by=updated_at&sort=desc&per_page=100`,
      { maxPages: opts.maxPages, error: "list closed MRs" },
    );
  }

  /** One page-bounded walk of an MR listing, with labels defaulted. */
  private async mrWindow(
    query: string,
    opts: { maxPages: number; error: string },
  ): Promise<GitLabMrWindow> {
    const walked = await this.pages<GitLabMr>(query, opts);
    return {
      items: walked.items.map(withLabels),
      pages: walked.pages,
      truncated: walked.truncated,
    };
  }

  /**
   * Merged merge requests updated since `updatedAfter`, newest first, one page.
   *
   * One page on purpose: the caller asks "which merges finished since the last
   * scan and still carry a status", which is a handful, and a ceiling it can
   * see is better than a walk that quietly stops. Neither event listing answers
   * it — `listMergeRequestsMergedSince` filters on the merge date and
   * `listMergeRequestsByLabels` pins `state=opened` — and this read is about
   * records that changed, which is exactly what its `updated_after` says.
   */
  async listMergedMergeRequests(opts: {
    updatedAfter: string;
    perPage?: number;
  }): Promise<GitLabMr[]> {
    const perPage = opts.perPage ?? 100;
    const batch = await this.request<GitLabMr[]>(
      "GET",
      `/merge_requests?state=merged` +
        `&updated_after=${encodeURIComponent(opts.updatedAfter)}` +
        `&per_page=${perPage}&page=1`,
      { error: "list merged MRs" },
    ) ?? [];
    return batch.map(withLabels);
  }

  /** Merge requests in any state created at or after `since`, all pages. */
  async listMergeRequestsCreatedSince(since: string): Promise<GitLabMr[]> {
    const { items } = await this.pages<GitLabMr>(
      `/merge_requests?state=all` +
        `&created_after=${encodeURIComponent(since)}&per_page=100`,
      { error: "list MRs by creation date" },
    );
    return items.map(withLabels);
  }

  /**
   * Open merge requests carrying **any** of `labels`, all pages.
   *
   * One request per label, merged by iid. Not one request with the names
   * joined: that host reads a `labels=a,b` list as a conjunction only when the
   * names come from different scopes, and returns nothing at all for two names
   * from the same scope — measured on 2026-10-31, where
   * `labels=status::approved,status::deploy-approved` returned 0 while
   * `status::approved` alone returned the one approved MR. The two approval
   * labels are alternatives, not a conjunction, so asking for each and
   * merging answers the question the caller actually has.
   *
   * `pages` counts every page read across every label, so a caller can say how
   * much it looked at: a short read has to be able to say it is short.
   */
  async listMergeRequestsByLabels(
    labels: readonly string[],
  ): Promise<{ mrs: GitLabMr[]; pages: number }> {
    if (labels.length === 0) return { mrs: [], pages: 0 };
    const byIid = new Map<number, GitLabMr>();
    let pages = 0;
    for (const label of labels) {
      // Same deliberate absence of `with_labels_details` as
      // `listOpenMergeRequests`: every caller here filters on label names.
      const read = await this.pages<GitLabMr>(
        `/merge_requests?state=opened&labels=${
          encodeURIComponent(label)
        }&per_page=100&with_merge_status_recheck=true`,
        { error: "list MRs by labels" },
      );
      pages += read.pages;
      for (const mr of read.items) {
        byIid.set(mr.iid, withLabels(mr));
      }
    }
    return { mrs: [...byIid.values()], pages };
  }

  /**
   * Merge requests whose source branch is exactly `branch`, in any state.
   *
   * The one-time plan backfill uses it: a plan file knows its kind and slug, so
   * the branch `mr_open_draft` would have used is a candidate, and the MR on it
   * is the only exact join available.
   */
  async listMergeRequestsBySourceBranch(
    branch: string,
  ): Promise<GitLabMr[]> {
    const data = await this.request<GitLabMr[]>(
      "GET",
      `/merge_requests?source_branch=${encodeURIComponent(branch)}` +
        "&state=all&per_page=20",
      { error: `list MRs for branch ${branch}` },
    );
    return (data ?? []).map(withLabels);
  }

  /** Every MR in any state, for the console's spec tree. */
  listAllMergeRequests(): Promise<GitLabMr[]> {
    return this.listOpenMergeRequests("all");
  }

  /** The project itself: the default branch decides which plans are merged. */
  async getProject(): Promise<{
    id: number;
    path_with_namespace?: string;
    default_branch?: string;
    web_url?: string;
  }> {
    return await this.request<{
      id: number;
      path_with_namespace?: string;
      default_branch?: string;
      web_url?: string;
    }>("GET", "", { error: "get project" }) ?? { id: Number(this.config.projectId) };
  }

  /** An MR's file diffs, every page. */
  async listMrDiffs(mrIid: number): Promise<Array<{
    old_path: string;
    new_path: string;
    diff: string;
    new_file?: boolean;
    deleted_file?: boolean;
    renamed_file?: boolean;
  }>> {
    const out: Array<{
      old_path: string;
      new_path: string;
      diff: string;
      new_file?: boolean;
      deleted_file?: boolean;
      renamed_file?: boolean;
    }> = [];
    for (let page = 1; page <= 30; page += 1) {
      const rows = await this.request<typeof out>(
        "GET",
        `/merge_requests/${mrIid}/diffs?per_page=100&page=${page}`,
        { error: `list diffs !${mrIid}` },
      ) ?? [];
      out.push(...rows);
      if (rows.length < 100) break;
    }
    return out;
  }

  /** The token's access level on this project (0 when it has none). */
  async accessLevel(): Promise<number> {
    const project = await this.request<{
      permissions?: {
        project_access?: { access_level?: number } | null;
        group_access?: { access_level?: number } | null;
      };
    }>("GET", "", { error: "get project permissions" });
    return Math.max(
      project?.permissions?.project_access?.access_level ?? 0,
      project?.permissions?.group_access?.access_level ?? 0,
    );
  }

  /** Find an MR whose merge commit (or squash) matches this SHA. */
  async findMergedMrByCommit(sha: string): Promise<GitLabMr | null> {
    const mrs = await this.request<GitLabMr[]>(
      "GET",
      `/merge_requests?state=merged&per_page=20&order_by=updated_at&sort=desc`,
      { error: "list merged MRs" },
    ) ?? [];
    for (const mr of mrs) {
      if (mr.merge_commit_sha === sha || mr.sha === sha) return withLabels(mr);
      // merge commit parents often include the MR head
      if (mr.merge_commit_sha && sha.startsWith(mr.merge_commit_sha)) {
        return withLabels(mr);
      }
    }
    // Fallback: commits API on each recent MR is heavy; try merge-base via
    // commit MR refs endpoint when available. A failed fallback read is an
    // ordinary "no such MR" here, not a failure, so this one reads the raw
    // response and the check below decides.
    const list = await gitlabRead({
      ...this.call(),
      path: this.projectPath(
        `/repository/commits/${encodeURIComponent(sha)}/merge_requests`,
      ),
    }, async (res) => {
      if (!res.ok) return null;
      return await res.json() as GitLabMr[];
    });
    const merged = list?.find((m) => m.state === "merged");
    if (merged) return withLabels(merged);
    return null;
  }

  /**
   * Commits on `ref` since `since`, newest first.
   *
   * The sweep uses it to find a change that landed without a merge request at
   * all: `parent_ids` is what separates a real change from the merge commit
   * that carries one.
   */
  async listCommitsSince(opts: {
    ref: string;
    since: string;
    perPage?: number;
  }): Promise<Array<{ id: string; title: string; parent_ids: string[] }>> {
    return await this.request<Array<{
      id: string;
      title: string;
      parent_ids: string[];
    }>>(
      "GET",
      `/repository/commits?ref_name=${encodeURIComponent(opts.ref)}` +
        `&since=${encodeURIComponent(opts.since)}` +
        `&per_page=${opts.perPage ?? 100}`,
      { error: "list commits" },
    ) ?? [];
  }

  /**
   * The merge requests a commit belongs to, of any state.
   *
   * A squash merge links its single commit to the MR; a direct push links
   * nothing. The sweep only asks whether the list is empty.
   */
  async mergeRequestsForCommit(sha: string): Promise<GitLabMr[]> {
    const list = await this.request<GitLabMr[]>(
      "GET",
      `/repository/commits/${encodeURIComponent(sha)}/merge_requests`,
      { error: "commit merge requests" },
    ) ?? [];
    return list.map(withLabels);
  }

  async listMergeRequestPipelines(
    mrIid: number,
  ): Promise<GitLabPipeline[]> {
    return await this.request<GitLabPipeline[]>(
      "GET",
      `/merge_requests/${mrIid}/pipelines?per_page=5`,
      { error: `list pipelines for !${mrIid}` },
    ) ?? [];
  }

  /** Every job of a pipeline, each at its newest attempt (retried ones left out). */
  async listPipelineJobs(pipelineId: number): Promise<GitLabJob[]> {
    const { items } = await this.pages<GitLabJob>(
      `/pipelines/${pipelineId}/jobs?per_page=100`,
      { error: `list jobs of pipeline ${pipelineId}` },
    );
    return items;
  }

  /** Run a finished job again; GitLab answers 403 when it is not retryable. */
  async retryJob(jobId: number): Promise<GitLabJob> {
    return await this.request<GitLabJob>("POST", `/jobs/${jobId}/retry`, {
      error: `retry job ${jobId}`,
    }) as GitLabJob;
  }

  /** Start a job that waits for a manual start. */
  async playJob(jobId: number): Promise<GitLabJob> {
    return await this.request<GitLabJob>("POST", `/jobs/${jobId}/play`, {
      error: `play job ${jobId}`,
    }) as GitLabJob;
  }

  /**
   * The environment a job deploys to, or null when it names none. The job's
   * environment is only in GraphQL, the environment's tier is in REST; a tier
   * GitLab does not answer is null.
   */
  async jobEnvironment(
    jobId: number,
  ): Promise<{ name: string; tier: string | null } | null> {
    const error = `read environment of job ${jobId}`;
    const path = (await this.getProject()).path_with_namespace;
    const answer = await gitlabRequest<{
      data?: {
        project?: { job?: { expandedEnvironmentName?: string | null } | null } | null;
      };
      errors?: Array<{ message: string }>;
    }>({
      ...this.call(),
      apiUrl: this.config.apiUrl.replace(/\/v4\/?$/, ""),
      path: "/graphql",
      method: "POST",
      body: {
        query:
          "query($path: ID!, $job: JobID!) { project(fullPath: $path) { job(id: $job) { expandedEnvironmentName } } }",
        variables: { path, job: `gid://gitlab/Ci::Build/${jobId}` },
      },
      error,
    });
    // GraphQL answers a refused or unknown job with a 200 and no job, which
    // must not read as "deploys nowhere".
    const job = answer?.data?.project?.job;
    if (!job) {
      const reason = answer?.errors?.map((e) => e.message).join("; ") || "no such job";
      throw new GitLabRequestError(`${error}: ${reason}`);
    }
    const name = job.expandedEnvironmentName;
    if (!name) return null;
    const environments = await this.request<Array<{ name: string; tier?: string | null }>>(
      "GET",
      `/environments?name=${encodeURIComponent(name)}`,
      { error },
    ) ?? [];
    return { name, tier: environments.find((e) => e.name === name)?.tier ?? null };
  }

  /**
   * The newest project pipelines on `ref` (`/projects/:id/pipelines`), default
   * branch by default. One page is enough for the latest pipeline read.
   */
  async listProjectPipelines(
    opts: { ref?: string; perPage?: number } = {},
  ): Promise<GitLabPipeline[]> {
    const query = new URLSearchParams();
    if (opts.ref) query.set("ref", opts.ref);
    query.set("per_page", String(opts.perPage ?? 1));
    query.set("order_by", "id");
    query.set("sort", "desc");
    return await this.request<GitLabPipeline[]>(
      "GET",
      `/pipelines?${query.toString()}`,
      { error: "list project pipelines" },
    ) ?? [];
  }

  async mergeMergeRequest(
    mrIid: number,
    opts?: { sha?: string; whenPipelineSucceeds?: boolean },
  ): Promise<GitLabMr> {
    return await this.request<GitLabMr>(
      "PUT",
      `/merge_requests/${mrIid}/merge`,
      {
        body: {
          should_remove_source_branch: false,
          ...(opts?.sha ? { sha: opts.sha } : {}),
          // `auto_merge` is the GitLab 17 name; older instances read the
          // first and ignore the second.
          ...(opts?.whenPipelineSucceeds
            ? { merge_when_pipeline_succeeds: true, auto_merge: true }
            : {}),
        },
        error: `merge !${mrIid}`,
      },
    ) as GitLabMr;
  }

  /**
   * Create a project label, or update it when the name is taken.
   *
   * GitLab answers a taken name with 409 or a 400 that says "already been
   * taken"; that is the update path, every other failure throws.
   */
  async upsertLabel(label: {
    name: string;
    color: string;
    description: string;
  }): Promise<"created" | "updated"> {
    const path = this.projectPath("/labels");
    const body = {
      name: label.name,
      color: label.color,
      description: label.description,
    };
    const res = await gitlabFetch({ ...this.call(), path, method: "POST", body });
    if (res.status === 201) return "created";
    const text = await res.text();
    const exists = res.status === 409 || /already been taken/i.test(text);
    if (!exists) {
      throw new Error(`create label ${label.name}: ${res.status} ${text}`);
    }
    const put = await gitlabFetch({
      ...this.call(),
      path: `${path}/${encodeURIComponent(label.name)}`,
      method: "PUT",
      body,
    });
    if (!put.ok) {
      throw new Error(
        `update label ${label.name}: ${put.status} ${await put.text()}`,
      );
    }
    return "updated";
  }

  async listProjectHooks(): Promise<Array<{ id: number; url: string }>> {
    return await this.request<Array<{ id: number; url: string }>>(
      "GET",
      `/hooks?per_page=100`,
      { error: "list hooks" },
    ) ?? [];
  }

  async ensureProjectWebhook(input: {
    url: string;
    token?: string;
  }): Promise<{ id: number; action: "created" | "updated" }> {
    const hooks = await this.listProjectHooks();
    const existing = hooks.find((h) => h.url === input.url);
    const body = webhookBody(input);
    if (existing) {
      await this.request("PUT", `/hooks/${existing.id}`, {
        body,
        parse: "none",
        error: "update hook",
      });
      return { id: existing.id, action: "updated" };
    }
    const created = await this.request<{ id: number }>("POST", `/hooks`, {
      body,
      error: "create hook",
    });
    return { id: created!.id, action: "created" };
  }
}

export function createGitLabClient(config: GitLabClientConfig): GitLabClient {
  return new GitLabClient(config);
}
