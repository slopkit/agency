import {
  gitlabFetch,
  gitlabHeaders,
  gitlabPages,
  gitlabRequest,
} from "./http.ts";
import type { LabelEvent } from "./mr-history.ts";
import { readMrLabelEvents } from "./mr-context.ts";
import { toLabelEvent } from "./mr-context-rows.ts";

/**
 * The page size a suffix that names none would be read as. Every suffix here
 * asks `per_page=100`; `pages()` reads the number out of the query itself, so
 * this is the fallback rather than a second copy to keep in step.
 */
const DEFAULT_PAGE_SIZE = 100;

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
   * GitLab 15.6+ merge status: `mergeable`, `conflict`, `checking`, `blocked`,
   * `pipeline`, `not_approved`, `draft`, `ci_must_pass`, … Absent on hosts old
   * enough to predate it, which the stalled-merge report reads as "unknown".
   */
  detailed_merge_status?: string | null;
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
  web_url?: string;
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

/** Strip GitLab Draft:/WIP: title prefix so undraft actually clears the flag. */
export function undraftTitle(title: string): string {
  return title.replace(/^(?:draft|wip):\s*/i, "");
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

  private headers(json = false): Record<string, string> {
    return gitlabHeaders(
      this.config.token,
      json,
      this.config.authScheme ?? "private-token",
    );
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
      apiUrl: this.config.apiUrl,
      token: this.config.token,
      // The per-user console client holds an OAuth token, which GitLab only
      // accepts as a bearer. Without this every request()-based call (get
      // project, get/update MR, label events) kept sending PRIVATE-TOKEN.
      authScheme: this.config.authScheme ?? "private-token",
      path: this.projectPath(suffix),
      method,
      fetchFn: this.fetchFn,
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
   * `pages` counts the pages read, so a caller can say how much it looked at.
   */
  private async pages<T>(
    suffix: string,
    opts: { error: string; allowStatus?: readonly number[] },
  ): Promise<{ items: T[]; pages: number }> {
    return await gitlabPages<T>({
      apiUrl: this.config.apiUrl,
      token: this.config.token,
      authScheme: this.config.authScheme ?? "private-token",
      fetchFn: this.fetchFn,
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
      apiUrl: this.config.apiUrl,
      token: this.config.token,
      authScheme: this.config.authScheme ?? "private-token",
      projectId: this.config.projectId,
      mrIid,
      fetchFn: this.fetchFn,
    });
    return rows.map(toLabelEvent);
  }

  async getMergeRequest(mrIid: number): Promise<GitLabMr> {
    const mr = await this.request<GitLabMr & { labels?: string[] }>(
      "GET",
      `/merge_requests/${mrIid}`,
      { error: `get MR !${mrIid}` },
    );
    return { ...mr!, labels: mr!.labels ?? [] };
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
      const res = await gitlabFetch({
        apiUrl: this.config.apiUrl,
        token: this.config.token,
        authScheme: this.config.authScheme ?? "private-token",
        fetchFn: this.fetchFn,
        path: this.projectPath(
          `/merge_requests/${mrIid}/notes?sort=desc&order_by=created_at` +
            `&per_page=100&page=${page}`,
        ),
      });
      if (!res.ok) {
        throw new Error(
          `list notes on !${mrIid}: ${res.status} ${await res.text()}`,
        );
      }
      let reachedOlder = false;
      for (const note of await res.json() as GitLabNote[]) {
        const at = Date.parse(note.created_at);
        if (!Number.isFinite(at) || at < boundary) {
          reachedOlder = true;
          break;
        }
        notes.push(note);
      }
      if (reachedOlder) break;
      const next = Number(res.headers.get("x-next-page"));
      if (!Number.isFinite(next) || next < 1) break;
      page = next;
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
    const res = await this.fetchFn(
      `${this.config.apiUrl}${this.projectPath(awardEmojiPath(input.mrIid, input.noteId))}`,
      {
        method: "POST",
        headers: this.headers(true),
        body: JSON.stringify({ name: input.name }),
      },
    );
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
    const existing = await this.fetchFn(
      `${this.config.apiUrl}${this.projectPath(`/labels/${encodeURIComponent(name)}`)}`,
      { headers: this.headers() },
    );
    if (existing.ok) return;
    if (existing.status !== 404) {
      throw new Error(
        `get label ${name}: ${existing.status} ${await existing.text()}`,
      );
    }
    const res = await this.fetchFn(
      `${this.config.apiUrl}${this.projectPath(`/labels`)}`,
      {
      method: "POST",
      headers: this.headers(true),
      body: JSON.stringify({ name, color, ...(description ? { description } : {}) }),
    });
    // 409 is a concurrent create by the previous run's sibling job.
    if (!res.ok && res.status !== 409) {
      throw new Error(`create label ${name}: ${res.status} ${await res.text()}`);
    }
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
    const res = await this.fetchFn(
      `${this.config.apiUrl}${this.projectPath(`/issues`)}`,
      {
      method: "POST",
      headers: this.headers(true),
      body: JSON.stringify({
        title: input.title,
        description: input.description,
        labels: (input.labels ?? []).join(","),
      }),
    });
    if (!res.ok) {
      throw new Error(`create issue: ${res.status} ${await res.text()}`);
    }
    return await res.json() as { iid: number; web_url?: string };
  }

  async createIssueNote(
    issueIid: number,
    body: string,
  ): Promise<{ id?: number }> {
    const res = await this.fetchFn(
      `${this.config.apiUrl}${this.projectPath(`/issues/${issueIid}/notes`)}`,
      {
      method: "POST",
      headers: this.headers(true),
      body: JSON.stringify({ body }),
    });
    if (!res.ok) {
      throw new Error(
        `create note on #${issueIid}: ${res.status} ${await res.text()}`,
      );
    }
    return await res.json() as { id?: number };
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
    return items.map((mr) => ({ ...mr, labels: mr.labels ?? [] }));
  }

  /**
   * How many MRs of this project were merged since `since` (an ISO timestamp).
   *
   * `per_page=1` because only `x-total` is wanted: the stalled-merge report
   * needs a count to explain a smaller scan, not a listing. A host that omits
   * the header gets `undefined` back rather than a guess.
   */
  async countMergeRequestsMergedSince(since: string): Promise<number | undefined> {
    return await this.countMergeRequests("merged", since);
  }

  /**
   * How many MRs of this project were closed, neither merged nor opened, since
   * `since`.
   *
   * Not `state=closed`: whether that state also counts merged MRs is a host's
   * business, and subtracting it beside the merged count would then subtract
   * the same merge twice — the unsafe direction, because it lets a failed read
   * look like a cleared backlog. What is left after `all` minus `opened`,
   * `merged`, and `locked` is closures by definition, whichever way a host
   * reports `closed`. Four `x-total` reads, once a night.
   *
   * A negative result (a host whose `state=all` lags its narrower reads) is
   * clamped to 0, which keeps the caller's guard strict.
   */
  async countMergeRequestsClosedSince(since: string): Promise<number | undefined> {
    const [all, opened, merged, locked] = await Promise.all([
      this.countMergeRequests("all", since),
      this.countMergeRequests("opened", since),
      this.countMergeRequests("merged", since),
      this.countMergeRequests("locked", since),
    ]);
    if (
      all === undefined || opened === undefined || merged === undefined ||
      locked === undefined
    ) {
      return undefined;
    }
    return Math.max(0, all - opened - merged - locked);
  }

  /** `x-total` for one state, or `undefined` when the host omits the header. */
  private async countMergeRequests(
    state: "opened" | "merged" | "locked" | "all",
    since: string,
  ): Promise<number | undefined> {
    const res = await this.fetchFn(
      `${this.config.apiUrl}${
        this.projectPath(
          `/merge_requests?state=${state}&updated_after=${
            encodeURIComponent(since)
          }` + `&per_page=1&page=1`,
        )
      }`,
      { headers: this.headers() },
    );
    if (!res.ok) {
      throw new Error(
        `count ${state} MRs: ${res.status} ${await res.text()}`,
      );
    }
    const total = res.headers.get("x-total");
    if (total === null) return undefined;
    const n = Number(total);
    return Number.isFinite(n) && n >= 0 ? n : undefined;
  }

  /**
   * Merged merge requests updated since `updatedAfter`, newest first, one page.
   *
   * One page on purpose: the caller asks "which merges finished since the last
   * scan", which is a handful, and a ceiling it can see is better than a walk
   * that quietly stops. Neither listing helper here answers it —
   * `listMergeRequestsByLabels` pins `state=opened`, and
   * `countMergeRequestsMergedSince` reads a count off `x-total`, not the
   * records the caller must read labels from.
   */
  async listMergedMergeRequests(opts: {
    updatedAfter: string;
    perPage?: number;
  }): Promise<GitLabMr[]> {
    const perPage = opts.perPage ?? 100;
    const res = await this.fetchFn(
      `${this.config.apiUrl}${
        this.projectPath(
          `/merge_requests?state=merged` +
            `&updated_after=${encodeURIComponent(opts.updatedAfter)}` +
            `&per_page=${perPage}&page=1`,
        )
      }`,
      { headers: this.headers() },
    );
    if (!res.ok) {
      throw new Error(`list merged MRs: ${res.status} ${await res.text()}`);
    }
    const batch = await res.json() as GitLabMr[];
    return batch.map((mr) => ({ ...mr, labels: mr.labels ?? [] }));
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
        byIid.set(mr.iid, { ...mr, labels: mr.labels ?? [] });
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
    return (data ?? []).map((mr) => ({ ...mr, labels: mr.labels ?? [] }));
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
  }> {
    return await this.request<{
      id: number;
      path_with_namespace?: string;
      default_branch?: string;
    }>("GET", "", { error: "get project" }) ?? { id: Number(this.config.projectId) };
  }

  /** Find an MR whose merge commit (or squash) matches this SHA. */
  async findMergedMrByCommit(sha: string): Promise<GitLabMr | null> {
    const mrs = await this.request<GitLabMr[]>(
      "GET",
      `/merge_requests?state=merged&per_page=20&order_by=updated_at&sort=desc`,
      { error: "list merged MRs" },
    ) ?? [];
    for (const mr of mrs) {
      if (mr.merge_commit_sha === sha || mr.sha === sha) return mr;
      // merge commit parents often include the MR head
      if (mr.merge_commit_sha && sha.startsWith(mr.merge_commit_sha)) {
        return mr;
      }
    }
    // Fallback: commits API on each recent MR is heavy; try merge-base via
    // commit MR refs endpoint when available.
    const commitMrs = await this.fetchFn(
      `${this.config.apiUrl}${
        this.projectPath(
          `/repository/commits/${encodeURIComponent(sha)}/merge_requests`,
        )
      }`,
      { headers: this.headers() },
    );
    if (commitMrs.ok) {
      const list = await commitMrs.json() as GitLabMr[];
      const merged = list.find((m) => m.state === "merged");
      if (merged) return { ...merged, labels: merged.labels ?? [] };
    }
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
    const res = await this.fetchFn(
      `${this.config.apiUrl}${
        this.projectPath(
          `/repository/commits?ref_name=${encodeURIComponent(opts.ref)}` +
            `&since=${encodeURIComponent(opts.since)}` +
            `&per_page=${opts.perPage ?? 100}`,
        )
      }`,
      { headers: this.headers() },
    );
    if (!res.ok) {
      throw new Error(`list commits: ${res.status} ${await res.text()}`);
    }
    return await res.json() as Array<{
      id: string;
      title: string;
      parent_ids: string[];
    }>;
  }

  /**
   * The merge requests a commit belongs to, of any state.
   *
   * A squash merge links its single commit to the MR; a direct push links
   * nothing. Five per page is plenty: a commit belongs to one MR in practice,
   * and the sweep only asks whether the list is empty.
   */
  async mergeRequestsForCommit(sha: string): Promise<GitLabMr[]> {
    const res = await this.fetchFn(
      `${this.config.apiUrl}${
        this.projectPath(
          `/repository/commits/${encodeURIComponent(sha)}/merge_requests`,
        )
      }`,
      { headers: this.headers() },
    );
    if (!res.ok) {
      throw new Error(`commit merge requests: ${res.status} ${await res.text()}`);
    }
    const list = await res.json() as GitLabMr[];
    return list.map((mr) => ({ ...mr, labels: mr.labels ?? [] }));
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

  async mergeMergeRequest(
    mrIid: number,
    opts?: { sha?: string },
  ): Promise<GitLabMr> {
    return await this.request<GitLabMr>(
      "PUT",
      `/merge_requests/${mrIid}/merge`,
      {
        body: {
          should_remove_source_branch: false,
          ...(opts?.sha ? { sha: opts.sha } : {}),
        },
        error: `merge !${mrIid}`,
      },
    ) as GitLabMr;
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
