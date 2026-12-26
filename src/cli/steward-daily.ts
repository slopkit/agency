#!/usr/bin/env node
/**
 * Dispatch the steward's daily session, then follow the run it dispatched.
 *
 * The receipt is a verdict about the turn starting, never about the work it
 * produces (`daily-session.ts`), and for two nights that was all anyone had: a
 * session answered, made zero tool calls, finished, and a page-watcher spent
 * half an hour printing `404`s. So after a successful dispatch this job reads
 * the day's page on the guard's own spacing, and while the page is missing it
 * reads the session it dispatched and asks once whether that session is still
 * working.
 *
 * Recovery follows what the runtime says about the session. A live `idle`
 * session keeps its one prompt, as the relay's silent-wake detector does: its
 * turn ended and its transcript can continue with the page as the next
 * instruction. A session that read `failed` has nothing to wake (the runtime
 * refuses the prompt with `409`), so the watch replaces it once through the
 * shared dispatch's non-live step — delete the failed same-day session, create
 * a fresh one with the first dispatch's inputs — and does the same for an
 * absent session when it holds those inputs. One prompt and one replacement at
 * most per run, neither retried; `running`, `creating` and `idle` are never
 * deleted.
 *
 * A recovery prompt refused by the model provider is different: no page poll
 * can fix a missing provider configuration or an empty balance, so the watch
 * stops on that poll and fails the job with the provider's answer. An ordinary
 * refusal keeps polling. Every other outcome exits `0` with one closing line,
 * and `steward-page` keeps its own red — the only job that sees the whole half
 * hour. A dispatch that produced no session throws before the watch, so a
 * refusal still fails with its own code and its own delay rather than sitting
 * out a twelve-minute window first.
 */
import { roleRuntimeClient } from "../runtime/role-runtime.ts";
import { stewardConversationId } from "../agent-ci/conversation-id.ts";
import { errorMessage } from "../errors.ts";
import {
  agencyStewardSessionName,
  agencyStewardSessionPrefix,
  isWorkingStatus,
} from "../runtime/session.ts";
import { stewardCreateEnv } from "../runtime/steward-env.ts";
import {
  DispatchUnconfirmedError,
  dispatchDailySession,
  dispatchExitCode,
  dispatchLine,
  replaceDailySession,
  reportDispatchError,
  type DailySessionClient,
  type DailySessionDispatch,
  type DailySessionDispatchInputs,
  type DailySessionRef,
  type DailySessionResult,
} from "../runtime/daily-session.ts";
import { classifyProviderRefusal } from "../runtime/provider-refusal.ts";
import { redactToken } from "../relay/wake-markers.ts";
import { stewardDailyBriefing } from "../runtime/daily-briefings.ts";
import {
  pagePath,
  PAGE_WORD,
  stewardPageReader,
  type PageWord,
  type StewardPageRead,
} from "../runtime/steward-page.ts";
import { cliFlags } from "../util/cli-args.ts";
import { utcDay } from "../util/day.ts";

const AGENT = "repo.slopkit.dev/agency-steward:latest";

export type StewardRuntimeClient = DailySessionClient;

/** The pipeline that dispatched this run, when the job that called knows it. */
export type DailyRun = {
  pipelineId?: string;
  scheduledAt?: string;
};

/**
 * The run's own name, as a sentence the session can act on.
 *
 * Two maintenance pipelines a day means "last night's pipeline" is ambiguous; a
 * review that names the run it is reviewing can be checked against that run's
 * logs. Omitted entirely when the caller has no id, rather than printed as
 * `pipeline=undefined`.
 */
function runSentence(run: DailyRun): string {
  const when = run.scheduledAt ? ` (scheduled ${run.scheduledAt})` : "";
  return `This review belongs to pipeline ${run.pipelineId}${when}: read that run's stalled-merges and cleanup jobs first.`;
}

export function buildDailyPrompt(date: string, run: DailyRun = {}): string {
  const parts = [`Daily steward review for ${date}.`];
  if (run.pipelineId) parts.push(runSentence(run));
  parts.push(stewardDailyBriefing());
  return parts.join(" ");
}

export type StewardDispatchOptions = {
  client: StewardRuntimeClient;
  date: string;
  agencyRepoUrl: string;
  defaultBranch: string;
  projectId: string;
  projectPath: string;
  /** Extra create-time env (see `stewardCreateEnv`). */
  env?: Record<string, string>;
  /** CI pipeline id and creation time, named in the prompt when present. */
  pipelineId?: string;
  scheduledAt?: string;
  /** The CI pipeline that dispatched this run, named in a failure line. */
  pipeline?: string;
  /** The waits between retries; a test injects a no-op (see dispatch-retry.ts). */
  retrySleep?: (ms: number) => Promise<void>;
};

/**
 * The inputs the first dispatch used, assembled once so the watch's replacement
 * sends the same prompt, clone, environment, day context and retry sleep.
 */
function stewardDailyInputs(
  opts: StewardDispatchOptions,
): DailySessionDispatch {
  return {
    client: opts.client,
    label: "steward-daily",
    name: agencyStewardSessionName(opts.date),
    prefix: agencyStewardSessionPrefix(),
    date: opts.date,
    agent: AGENT,
    prompt: buildDailyPrompt(opts.date, {
      pipelineId: opts.pipelineId,
      scheduledAt: opts.scheduledAt,
    }),
    role: "steward",
    mode: "daily",
    conversationId: stewardConversationId(opts.date),
    projectId: opts.projectId,
    projectPath: opts.projectPath,
    repoUrl: opts.agencyRepoUrl,
    defaultBranch: opts.defaultBranch,
    env: opts.env,
    pipeline: opts.pipeline,
    retrySleep: opts.retrySleep,
  };
}

export async function dispatchStewardDaily(
  opts: StewardDispatchOptions,
): Promise<DailySessionResult> {
  return dispatchDailySession(stewardDailyInputs(opts));
}

/** How long the watch follows the run it dispatched, in seconds. */
export const WATCH_WINDOW_S = 720;
/**
 * The guard's own spacing, so the two jobs poll the page alike. Under the
 * guard's fifteen seconds would put more reads in the same window than the
 * paired job makes, without learning anything sooner.
 */
export const WATCH_POLL_S = 15;

/** One page read for the day, as the job wires it. Never throws. */
export type StewardPageReader = (date: string) => Promise<StewardPageRead>;

/** What the watch saw when its window ended or its page arrived. */
export type WatchOutcome = {
  /** The class's log word: `present`, `missing`, `cannot-read`, `could-not-read`. */
  page: PageWord;
  /** The last status read from the session, or `absent`; omitted when no read happened. */
  session?: string;
  /** Prompts the runtime accepted. A refusal does not count. */
  prompted: number;
  /** Replacements the runtime accepted. A refusal does not count. */
  replaced: number;
  /** Page reads the watch made. */
  polls: number;
};

/**
 * The recovery prompt: the day's page named by path, and the work that was
 * left undone. A fixed sentence plus the date, so nothing the model wrote, the
 * page said, or a comment carried can reach it.
 */
export function recoveryPrompt(date: string): string {
  return `The daily steward review for ${date} stopped without writing ${pagePath(date)}. Write that page now and continue the review.`;
}

/** The one line the watch's window ends on. */
export function watchLine(outcome: WatchOutcome): string {
  const session = outcome.session === undefined ? "" : ` session=${outcome.session}`;
  return `watch page=${outcome.page}${session} prompted=${outcome.prompted} replaced=${outcome.replaced}`;
}

/** The calls the watch makes: read and prompt a session, or replace it. */
export type StewardWatchClient = Pick<
  StewardRuntimeClient,
  "getByName" | "prompt" | "delete" | "create"
>;

export type StewardWatchOptions = {
  /** The day the dispatch targeted, taken once by the caller. */
  date: string;
  /** The dispatch's own client, widened for the replacement's delete and create. */
  client: StewardWatchClient;
  readPage: StewardPageReader;
  /**
   * The inputs the first dispatch used. Absent means the watch has nothing to
   * create a replacement with, so absent and failed reads act nothing.
   */
  replacement?: DailySessionDispatchInputs;
  /** Follows the run this long; the CLI's `--watch-s` overrides, the job passes nothing. */
  windowS?: number;
  /** Injected so the suite does not wait twelve minutes. */
  sleep?: (ms: number) => Promise<void>;
  log?: (...args: unknown[]) => void;
  /**
   * A secret the runtime's error text must never carry into the log or the job
   * line (the role's PAT, from the create env). Empty or absent changes nothing.
   */
  token?: string;
};

/**
 * Follow the session the dispatch just started, for a bounded window.
 *
 * The page decides: `present` ends the watch, `cannot-read` ends it too (asking
 * again cannot change a credential answer, and a page this job cannot see is no
 * proof it is absent), and every other class polls again. Only a `not-yet` says
 * the page is absent, and only then is the session read — a working session is
 * waited on, `failed` and absent are replaced once, and any other non-live
 * status is prompted once. Reads never decide anything: a page read that throws
 * is `could-not-read`, a session read that throws is "next poll", and neither
 * acts.
 */
export async function watchStewardRun(
  opts: StewardWatchOptions,
): Promise<WatchOutcome> {
  const windowS = opts.windowS ?? WATCH_WINDOW_S;
  const log = opts.log ?? console.log;
  const sleep = opts.sleep ??
    ((ms: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const polls = Math.max(1, Math.ceil(windowS / WATCH_POLL_S));
  // The name the dispatch created or prompted, derived from the day it used.
  const name = agencyStewardSessionName(opts.date);
  const prompt = recoveryPrompt(opts.date);
  const token = (opts.token ?? "").trim();
  const redact = (message: string) => redactToken(message, token);

  let prompted = 0;
  let promptTried = false;
  let replaced = 0;
  let replaceTried = false;
  let session: string | undefined;
  let made = 0;
  const replacement = opts.replacement
    ? { ...opts.replacement, client: opts.client }
    : undefined;
  // Initialised for the compiler; the loop runs at least once.
  let last: StewardPageRead = {
    path: pagePath(opts.date),
    code: "000",
    verdict: "could-not-read",
  };

  const replace = async (failed: DailySessionRef | null): Promise<void> => {
    if (replaceTried || !replacement) return;
    // Once, ever, and never retried: a replacement that starts and fails again
    // does not start a third session.
    replaceTried = true;
    const result = await replaceDailySession(replacement, failed);
    if (result.outcome === "accepted") {
      replaced++;
      log(`watch replace=accepted id=${result.id}`);
    } else {
      log(`watch replace=${result.outcome}`);
    }
  };

  const readSession = async (): Promise<void> => {
    let found: DailySessionRef | null;
    try {
      found = await opts.client.getByName(name);
    } catch (e) {
      // Not a verdict: nothing is prompted, and the next poll reads again.
      log(`watch session=unreadable error=${redact(errorMessage(e))}`);
      return;
    }
    if (!found) {
      session = "absent";
      log(`watch session=absent name=${name}`);
      await replace(null);
      return;
    }
    session = found.status;
    log(`watch session=${found.status} name=${name}`);
    // A failed session has nothing to wake: replace it once instead of sending
    // the prompt the runtime refuses with 409. A live session is never deleted.
    if (found.status === "failed") {
      await replace(found);
      return;
    }
    if (isWorkingStatus(found.status) || promptTried) return;
    // Once, ever: a refusal is its own line and is not retried, because one
    // prompt is the whole recovery policy.
    promptTried = true;
    try {
      await opts.client.prompt(found, prompt);
      prompted++;
      log(`watch prompt=accepted session=${found.status} id=${found.id}`);
    } catch (e) {
      const message = redact(errorMessage(e));
      log(
        `watch prompt=refused session=${found.status} id=${found.id} error=${message}`,
      );
      // A provider refusal is a fault no further prompt or page poll can fix.
      // End the watch through the dispatch failure path so the job prints the
      // provider's own answer on one line and exits 1 (never the 75 retry).
      if (classifyProviderRefusal(e) !== "ordinary") {
        throw new DispatchUnconfirmedError(
          `steward-daily watch prompt refused session=${name}: ${message}`,
          "refused",
        );
      }
    }
  };

  for (let poll = 1; poll <= polls; poll++) {
    made = poll;
    try {
      last = await opts.readPage(opts.date);
    } catch (e) {
      // The shared reader classifies a throw already; this keeps the watch
      // honest against a reader that does not.
      last = { path: pagePath(opts.date), code: redact(errorMessage(e)), verdict: "could-not-read" };
    }
    log(
      `watch page attempt ${poll} ${last.code} ${PAGE_WORD[last.verdict]} ${last.path}`,
    );
    if (last.verdict === "present") break;
    if (last.verdict === "cannot-read") break;
    // `could-not-read` is retried and never read as an absent page: it never
    // reads the session and never prompts.
    if (last.verdict === "not-yet") await readSession();
    // No sleep after the last poll: the window is already spent.
    if (poll < polls) await sleep(WATCH_POLL_S * 1000);
  }

  const outcome: WatchOutcome = {
    page: PAGE_WORD[last.verdict],
    ...(session !== undefined ? { session } : {}),
    prompted,
    replaced,
    polls: made,
  };
  log(watchLine(outcome));
  return outcome;
}

export type StewardDailyRunOptions = {
  client: StewardRuntimeClient;
  /** The page reader `main` wires, or a fake in the suite. */
  readPage: StewardPageReader;
  /**
   * `YYYY-MM-DD` to dispatch for; defaults to today. Resolved once here so a run
   * that crosses UTC midnight still watches the page it dispatched for.
   */
  date?: string;
  agencyRepoUrl: string;
  defaultBranch: string;
  projectId: string;
  projectPath: string;
  env?: Record<string, string>;
  pipelineId?: string;
  scheduledAt?: string;
  pipeline?: string;
  retrySleep?: (ms: number) => Promise<void>;
  /** Pinned so the suite can put the run either side of UTC midnight. */
  now?: () => Date;
  watchWindowS?: number;
  sleep?: (ms: number) => Promise<void>;
  log?: (...args: unknown[]) => void;
};

/**
 * The job: dispatch, print the receipt, then watch. A dispatch that cannot
 * confirm a session throws before the watch, so a refusal keeps its exit code
 * and its delay.
 */
export async function runStewardDaily(
  opts: StewardDailyRunOptions,
): Promise<{ dispatch: DailySessionResult; watch: WatchOutcome }> {
  const now = opts.now ?? (() => new Date());
  const date = opts.date ?? utcDay(now());
  const log = opts.log ?? console.log;
  const dispatchInputs = stewardDailyInputs({
    client: opts.client,
    date,
    agencyRepoUrl: opts.agencyRepoUrl,
    defaultBranch: opts.defaultBranch,
    projectId: opts.projectId,
    projectPath: opts.projectPath,
    ...(opts.env ? { env: opts.env } : {}),
    ...(opts.pipelineId ? { pipelineId: opts.pipelineId } : {}),
    ...(opts.scheduledAt ? { scheduledAt: opts.scheduledAt } : {}),
    ...(opts.pipeline ? { pipeline: opts.pipeline } : {}),
    ...(opts.retrySleep ? { retrySleep: opts.retrySleep } : {}),
  });
  const dispatch = await dispatchDailySession(dispatchInputs);
  log(dispatchLine(dispatch));
  const token = (opts.env?.GITLAB_TOKEN || opts.env?.GITHUB_TOKEN ||
    opts.env?.KIT_TOKEN_STEWARD || "").trim();
  const watch = await watchStewardRun({
    date,
    client: opts.client,
    readPage: opts.readPage,
    replacement: dispatchInputs,
    ...(opts.watchWindowS !== undefined ? { windowS: opts.watchWindowS } : {}),
    ...(opts.sleep ? { sleep: opts.sleep } : {}),
    ...(token ? { token } : {}),
    log,
  });
  return { dispatch, watch };
}

export const USAGE = "usage: steward-daily.ts [--watch-s S]";

/** `--watch-s` is the watch window; the job passes nothing, so the default is the policy. */
export function parseArgs(
  argv: string[],
): { watchWindowS: number } | { error: string } {
  let watchWindowS = WATCH_WINDOW_S;
  for (const { flag, arg, value } of cliFlags(argv)) {
    if (flag === "--watch-s") {
      const raw = value();
      const n = raw === undefined || raw === "" ? Number.NaN : Number(raw);
      if (!Number.isFinite(n) || n <= 0) {
        return { error: "--watch-s needs a positive number of seconds" };
      }
      watchWindowS = n;
    } else {
      return { error: `unknown argument: ${arg}` };
    }
  }
  return { watchWindowS };
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if ("error" in options) {
    console.error(`steward-daily: ${options.error}`);
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }
  const client = roleRuntimeClient("steward", process.env);
  await runStewardDaily({
    client: client as unknown as StewardRuntimeClient,
    readPage: stewardPageReader(process.env),
    agencyRepoUrl: process.env.KIT_AGENCY_REPO_URL ||
      "https://gitlab.techtailors.net/slopkit/agency.git",
    defaultBranch: process.env.CI_DEFAULT_BRANCH || "main",
    projectId: process.env.CI_PROJECT_ID || "",
    projectPath: process.env.CI_PROJECT_PATH || "slopkit/agency",
    env: stewardCreateEnv(process.env),
    ...(process.env.CI_PIPELINE_ID
      ? { pipelineId: process.env.CI_PIPELINE_ID, pipeline: process.env.CI_PIPELINE_ID }
      : {}),
    ...(process.env.CI_PIPELINE_CREATED_AT
      ? { scheduledAt: process.env.CI_PIPELINE_CREATED_AT }
      : {}),
    watchWindowS: options.watchWindowS,
  });
}

if (import.meta.main) {
  main().catch((err) => {
    reportDispatchError(err);
    process.exit(dispatchExitCode(err));
  });
}
