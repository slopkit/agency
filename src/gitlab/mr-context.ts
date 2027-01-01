/**
 * One reader for a merge request's context.
 *
 * A wake reads four things about one merge request: its label events with the
 * actor that wrote each one, its snapshot, its notes with their diff
 * locations, and its recent commits. They are one call here, and this module
 * builds paths rather than requests: the shared call shape in `./http.ts`
 * owns the auth header, the request budget and the failure text, and its page
 * walk owns pagination. That is why the decision module next door holds no
 * HTTP, no page size and no retry policy.
 *
 * Patience is an argument, not a default. With none, a read makes one attempt
 * — a tool fails fast, so the tool-facing client never retries. The wake hands
 * over its ten-minute policy beside the read that spends it.
 */
import {
  gitlabPages,
  gitlabRequest,
  GitLabRequestError,
  type GitLabAuthScheme,
  type GitLabCall,
} from "./http.ts";
import type { RetryOptions } from "./retry.ts";
import { withRetry } from "./retry.ts";
import type { ReportReadRetry } from "./report-read.ts";
import {
  mapCommits,
  mapDiscussionNotes,
  mapLabelEvents,
  mapMrSnapshot,
  type GitLabCommitRow,
  type GitLabLabelEventRow,
  type GitLabMrRow,
  type GitLabNoteRow,
  type LabelEventWithUser,
  type MrCommit,
  type MrNote,
  type MrSnapshot,
} from "./mr-context-rows.ts";

/**
 * How long a read may keep trying.
 *
 * `attempts` is required: `withRetry` has a quiet default of five, and a
 * caller that wanted "one attempt" must not inherit a patience it never asked
 * for.
 */
export type MrContextPatience = RetryOptions & { attempts: number };

export type MrContextReaderConfig = {
  /** Instance base, already ending in `/api/v4`. */
  apiUrl: string;
  token: string;
  /** How `token` is presented: PATs to the tools, a bearer to the console. */
  authScheme?: GitLabAuthScheme;
  projectId: string;
  mrIid: number;
  /** Inject a fake or retrying fetch. */
  fetchFn?: typeof fetch;
  /** Abort one attempt after this many milliseconds. */
  timeoutMs?: number;
  /** Absent means a single attempt. */
  patience?: MrContextPatience;
  /** The nightly report read retry, when this read is a report's. */
  retry?: ReportReadRetry;
};

/** The four reads together, in the shapes the decision consumes. */
export type MrContext = {
  labelEvents: LabelEventWithUser[];
  mr: MrSnapshot;
  notes: MrNote[];
  commits: MrCommit[];
};

/**
 * One page of a hundred label events.
 *
 * The wake shows its twelve most recent and the round budget counts adds over
 * the window a hundred events covers. Reading a second page is a decision
 * about the budget, not about this reader, so the bound stays one page.
 */
const LABEL_EVENT_PAGE_SIZE = 100;

/** Same bound, same reason: the prompt shows the newest fifty notes. */
const DISCUSSION_PAGE_SIZE = 100;

/** The prompt names the eight most recent commits. */
const COMMIT_PAGE_SIZE = 8;

/** None of the four reads follows a cursor. */
const ONE_PAGE = 1;

/** The quiet answer: one attempt, and whatever it said stands. */
const ONE_ATTEMPT: MrContextPatience = { attempts: 1 };

function callOf(config: MrContextReaderConfig): GitLabCall {
  return {
    apiUrl: config.apiUrl,
    token: config.token,
    ...(config.authScheme ? { authScheme: config.authScheme } : {}),
    ...(config.fetchFn ? { fetchFn: config.fetchFn } : {}),
    ...(config.timeoutMs != null ? { timeoutMs: config.timeoutMs } : {}),
    ...(config.retry ? { retry: config.retry } : {}),
  };
}

function mrPath(config: MrContextReaderConfig, suffix: string): string {
  return `/projects/${encodeURIComponent(config.projectId)}` +
    `/merge_requests/${config.mrIid}${suffix}`;
}

/** One read under the caller's patience. No patience means one attempt. */
function attempt<T>(
  config: MrContextReaderConfig,
  read: () => Promise<T>,
): Promise<T> {
  return withRetry(read, config.patience ?? ONE_ATTEMPT);
}

export async function readMrLabelEvents(
  config: MrContextReaderConfig,
): Promise<LabelEventWithUser[]> {
  return await attempt(config, async () => {
    const { items } = await gitlabPages<GitLabLabelEventRow>({
      ...callOf(config),
      path: mrPath(
        config,
        `/resource_label_events?per_page=${LABEL_EVENT_PAGE_SIZE}`,
      ),
      pageSize: LABEL_EVENT_PAGE_SIZE,
      maxPages: ONE_PAGE,
      error: `list label events on !${config.mrIid}`,
    });
    return mapLabelEvents(items);
  });
}

export async function readMrSnapshot(
  config: MrContextReaderConfig,
): Promise<MrSnapshot> {
  return await attempt(config, async () => {
    const row = await gitlabRequest<GitLabMrRow>({
      ...callOf(config),
      path: mrPath(config, ""),
      error: `read !${config.mrIid}`,
    });
    if (!row) {
      throw new GitLabRequestError(
        `read !${config.mrIid}: empty response body`,
      );
    }
    return mapMrSnapshot(row);
  });
}

export async function readMrNotes(
  config: MrContextReaderConfig,
): Promise<MrNote[]> {
  return await attempt(config, async () => {
    const { items } = await gitlabPages<
      { notes?: GitLabNoteRow[] | null }
    >({
      ...callOf(config),
      path: mrPath(config, `/discussions?per_page=${DISCUSSION_PAGE_SIZE}`),
      pageSize: DISCUSSION_PAGE_SIZE,
      maxPages: ONE_PAGE,
      error: `list discussions on !${config.mrIid}`,
    });
    return mapDiscussionNotes(items);
  });
}

export async function readMrCommits(
  config: MrContextReaderConfig,
): Promise<MrCommit[]> {
  return await attempt(config, async () => {
    const { items } = await gitlabPages<GitLabCommitRow>({
      ...callOf(config),
      path: mrPath(config, `/commits?per_page=${COMMIT_PAGE_SIZE}`),
      pageSize: COMMIT_PAGE_SIZE,
      maxPages: ONE_PAGE,
      error: `list commits on !${config.mrIid}`,
    });
    return mapCommits(items);
  });
}

/** The four reads, in parallel, as one answer. */
export async function readMrContext(
  config: MrContextReaderConfig,
): Promise<MrContext> {
  const [labelEvents, mr, notes, commits] = await Promise.all([
    readMrLabelEvents(config),
    readMrSnapshot(config),
    readMrNotes(config),
    readMrCommits(config),
  ]);
  return { labelEvents, mr, notes, commits };
}
