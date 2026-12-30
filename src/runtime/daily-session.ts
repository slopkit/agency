/**
 * The one dispatch algorithm behind a daily role session (guardian, janitor,
 * steward).
 *
 * Every daily role does the same thing to the supervisor: find this run's
 * session by name, prune that role's runs older than a week, prompt the session
 * when it is still live, and otherwise replace it. The scope differs (per
 * project or per instance), the prompt and `work.context` differ, and a lane may
 * leave a run already there alone (`join`); nothing else differs, so the order
 * of the calls is written once here.
 *
 * Only reads are retried. A prune and a `getByName` are idempotent; `prompt` and
 * `create` are not, and a double-create in a nightly job would be new behaviour
 * rather than a restore. Create recovery belongs to the relay's MR lane.
 *
 * A `prompt` or `create` that throws a retryable answer is not retried, but it
 * is not reported blind either: the edge's read timeout (`524`) means the call
 * reached the runtime and the turn may well be running, so the dispatch reads
 * the session back once and decides from its status. `running`/`creating` is
 * the turn in flight; `idle`, a missing session, and a failed read are each
 * unconfirmed. An answer about the request itself (`401`, `403`, `404`) is a
 * rejection: no read is made, because a read cannot turn a rejection into an
 * acceptance. An error that carries no status at all — a dead socket, a
 * `TypeError` — is neither: nothing said no, so it takes the read path too and
 * its line says the call got no answer rather than that it was refused.
 *
 * A failure carries its kind, because a pipeline acts on the difference: a
 * refusal (`refused`) and a configuration error exit `1`, while a handoff that
 * could not reach the runtime (`unconfirmed`) exits `75` and is retried. A read
 * or prune whose whole series ran out is that second kind: nothing was
 * dispatched, so the handoff is provably undone.
 */
import { errorMessage } from "../errors.ts";
import { utcDay } from "../util/day.ts";
import {
  DISPATCH_ATTEMPTS,
  dispatchErrorStatus,
  isRetryableDispatchError,
  withDispatchRetry,
  type DispatchRetryOpts,
} from "./dispatch-retry.ts";
import { isLiveStatus, isResumableStatus, isWorkingStatus } from "./session.ts";

/** A supervisor session, as much of it as daily dispatch reads. */
export type DailySessionRef = {
  id: string;
  name?: string;
  agent: string;
  status: string;
};

/**
 * The supervisor calls a daily dispatch makes. Narrow on purpose: a test needs
 * a fake, not an HTTP client.
 */
export type DailySessionClient = {
  getByName: (name: string) => Promise<DailySessionRef | null>;
  list: () => Promise<DailySessionRef[]>;
  create: (input: {
    name?: string;
    agent: string;
    backend?: "nix";
    work?: { prompt?: string; context?: unknown };
    workdir?: { kind: "clone"; url: string; ref?: string; depth?: number };
    env?: Record<string, string>;
  }) => Promise<DailySessionRef>;
  prompt: (session: { id: string }, prompt: string) => Promise<unknown>;
  delete: (id: string) => Promise<void>;
};

/** How long a past run stays around after its date. */
const KEEP_DAYS = 7;

/**
 * What the dispatch knows about the turn when it returns.
 *
 * `accepted` is the supervisor answering the call itself. Every `verified-*` is
 * a read of the session, taken after the call threw or, for `join`, in place of
 * a call, and says what the runtime answered about
 * the session: the turn is running (`running`, `creating`), or the session came
 * up (`started`). It is a verdict about the turn starting, never about the work
 * the turn produces.
 */
export type DispatchVerdict =
  | "accepted"
  | "verified-running"
  | "verified-creating"
  | "verified-started";

export type DailySessionResult = {
  /** Retry-log prefix and the summary's own prefix, e.g. `guardian-daily`. */
  label: string;
  /** `join` sent nothing: the day's run was already there (`join` below). */
  action: "create" | "prompt" | "join";
  id: string;
  pruned: number;
  verdict: DispatchVerdict;
};

/**
 * Which of two failures a handoff hit.
 *
 * `refused` is an answer about the request itself — a `401`, `403`, `404`, any
 * status that says the call was not accepted. `unconfirmed` is everything else
 * that cannot say the turn started: a read-back that found no working session,
 * or a call that carried no status at all (a dead socket). The pipeline retries
 * the second and must never retry the first: a credential problem has to reach a
 * person on its first answer.
 */
export type DispatchFailureKind = "refused" | "unconfirmed";

/**
 * A dispatch that cannot say the turn started. The message is the job's failure
 * line: session name, pipeline, and what the runtime answered (or that its
 * status could not be read).
 */
export class DispatchUnconfirmedError extends Error {
  readonly kind: DispatchFailureKind;

  constructor(message: string, kind: DispatchFailureKind = "unconfirmed") {
    super(message);
    this.name = "DispatchUnconfirmedError";
    this.kind = kind;
  }
}

/**
 * The exit code for a failed handoff: `75` (`EX_TEMPFAIL`) when the work is
 * provably undone, `1` for everything else.
 *
 * The daily jobs retry exit `75` twice, so a runtime that is merely not there
 * costs a retry instead of the night's review. A refusal, and a plain
 * configuration error such as a missing `KIT_TOKEN_JANITOR`, stay `1` and are
 * never retried.
 */
export const DISPATCH_TEMPFAIL_EXIT = 75;

export function dispatchExitCode(error: unknown): number {
  return error instanceof DispatchUnconfirmedError && error.kind === "unconfirmed"
    ? DISPATCH_TEMPFAIL_EXIT
    : 1;
}

/** The one summary line: action, id, pruned, then what the runtime answered. */
export function dispatchLine(result: DailySessionResult): string {
  return `${result.label} ${result.action} id=${result.id} pruned=${result.pruned} verdict=${result.verdict}`;
}

/**
 * The job's failure output.
 *
 * An unconfirmed dispatch already carries everything a reader needs on one line
 * (session, pipeline, status), so it is printed as itself rather than with a
 * stack trace that buries the sentence. Anything else is a bug or a configuration
 * error and keeps its stack as evidence.
 */
export function reportDispatchError(
  error: unknown,
  logError: (line: unknown) => void = console.error,
): void {
  if (error instanceof DispatchUnconfirmedError) {
    logError(error.message);
    return;
  }
  logError(error);
}

/**
 * The CLI half shared by the daily lanes: print the lane's summary line when
 * it has one, or report a failed dispatch and exit with its code. The exit
 * override exists for tests; production exits the process.
 */
export function runDailyEntrypoint(
  main: () => Promise<string | void>,
  opts: {
    log?: (line: string) => void;
    logError?: (line: unknown) => void;
    exit?: (code: number) => void;
  } = {},
): Promise<void> {
  const log = opts.log ?? ((line: string) => console.log(line));
  const logError = opts.logError ?? ((line: unknown) => console.error(line));
  const exit = opts.exit ?? ((code: number) => process.exit(code));
  return main().then(
    (line) => {
      if (line !== undefined) log(line);
    },
    (error) => {
      reportDispatchError(error, logError);
      exit(dispatchExitCode(error));
    },
  );
}

export type DailySessionDispatch = {
  client: DailySessionClient;
  /** Retry-log prefix that names the caller, e.g. `guardian-daily`. */
  label: string;
  /** This run's session name. */
  name: string;
  /** Names this role's earlier runs in the same scope. */
  prefix: string;
  /** `YYYY-MM-DD`; a pruned session's age is measured from here. */
  date: string;
  agent: string;
  prompt: string;
  /**
   * The role the session runs as, written to `work.context.role`.
   *
   * Together with `date` above, these are the agent's initial data; a lane that
   * needs a seventh key (the janitor's focus) carries it in `context`.
   */
  role: string;
  /** `work.context.mode`, e.g. `daily`, `survey`, `sweep`. */
  mode: string;
  /** This run's conversation id, written to `work.context.conversationId`. */
  conversationId: string;
  projectId: string;
  projectPath: string;
  /** Extra `work.context` entries beside the six above. */
  context?: Record<string, unknown>;
  repoUrl: string;
  defaultBranch: string;
  /** Clone depth; `0` is a full clone. Omitted keeps the runtime default. */
  workdirDepth?: number;
  /** Extra env merged into the session service (Rig create-env support). */
  env?: Record<string, string>;
  /**
   * When to leave this run's session alone instead of prompting or replacing it.
   *
   * `working`: its turn is still running, and a prompt would queue the whole job
   * a second time behind it. `ran`: it exists at all, finished and parked runs
   * included, so the job runs once a day. A failed session is replaced either
   * way. Absent prompts any live session.
   */
  join?: "working" | "ran";
  /** The CI pipeline that dispatched this run, named in a failure line. */
  pipeline?: string;
  /**
   * The waits between retries; a test injects a no-op (production: five waits
   * of 10, 30, 60, 120 and 180 s, each jittered inside its upper half).
   */
  retrySleep?: (ms: number) => Promise<void>;
};

/**
 * The calls a non-live replacement makes: read the day's session back, remove
 * the failed one, create the fresh one. No prune, no prompt.
 */
export type DailySessionReplaceClient = Pick<
  DailySessionClient,
  "getByName" | "create" | "delete"
>;

/** The dispatch inputs, without the client a caller supplies. */
export type DailySessionDispatchInputs = Omit<DailySessionDispatch, "client">;

/** The inputs a non-live replacement needs. */
export type DailySessionReplacementInputs = DailySessionDispatchInputs & {
  client: DailySessionReplaceClient;
};

/** What a replacement did, as the trace names it. */
export type DailySessionReplaceOutcome =
  | { outcome: "accepted"; id: string }
  | { outcome: "refused" }
  | { outcome: "unconfirmed" };

/** The phase a failure line names: the two calls that start work, or a read. */
type DispatchAction = "create" | "prompt" | "dispatch";

/** The line a reader gets when the runtime may or may not have taken the work. */
function unconfirmed(
  opts: DailySessionReplacementInputs,
  action: DispatchAction,
  detail: string,
): DispatchUnconfirmedError {
  return new DispatchUnconfirmedError(
    `${opts.label} ${action} unconfirmed session=${opts.name}${pipelineTag(opts)}: ${detail}`,
    "unconfirmed",
  );
}

/** The line a reader gets when the runtime answered about the request itself. */
function rejected(
  opts: DailySessionReplacementInputs,
  action: DispatchAction,
  status: number | null,
  detail: string,
): DispatchUnconfirmedError {
  return new DispatchUnconfirmedError(
    `${opts.label} ${action} rejected session=${opts.name}${pipelineTag(opts)} status=${status ?? "unknown"}: ${detail}`,
    "refused",
  );
}

function pipelineTag(opts: DailySessionReplacementInputs): string {
  return opts.pipeline ? ` pipeline=${opts.pipeline}` : "";
}

/**
 * The runtime's `work.context` for a daily lane: the six fields every lane
 * shares, then whatever this lane adds.
 *
 * The lanes differed only in their values and used to spell this object out
 * five times, so a new context key was five edits and a lane could silently
 * drop one. The key set is the agent's initial data, which is why it is stated
 * beside the dispatch that sends it.
 */
function sessionContext(
  opts: DailySessionReplacementInputs,
): Record<string, unknown> {
  return {
    conversationId: opts.conversationId,
    projectId: opts.projectId,
    projectPath: opts.projectPath,
    role: opts.role,
    date: opts.date,
    mode: opts.mode,
    ...opts.context,
  };
}

/**
 * The run a daily lane reads off the CI job that started it.
 *
 * Every lane reads the same things from its own job — the day, the project, the
 * clone it works in, the branch, and the pipeline that dispatched it — and used
 * to spell them out in its `main`. That made one new field (or one changed
 * default for an absent variable) an edit in every lane, and let a lane pick its
 * own answer to a question the others answered differently. Only the clone URL's
 * override is per role (`KIT_GUARDIAN_REPO_URL`, `KIT_JANITOR_REPO_URL`, …), so
 * it is the one thing the caller passes in; absent, it is the job's own project
 * URL with `.git` appended, which is what GitLab clones.
 *
 * A lane whose clone is not the job's project — the steward works in the agency
 * repository — keeps its own settings rather than borrowing the fallback here.
 */
export function ciRunFromEnv(
  env: NodeJS.ProcessEnv,
  opts: { repoUrl?: string | undefined } = {},
): Pick<
  DailySessionDispatch,
  | "date"
  | "projectId"
  | "projectPath"
  | "repoUrl"
  | "defaultBranch"
  | "pipeline"
> {
  const projectUrl = env.CI_PROJECT_URL || "";
  return {
    date: utcDay(),
    projectId: env.CI_PROJECT_ID || "",
    projectPath: env.CI_PROJECT_PATH || "",
    repoUrl: opts.repoUrl || (projectUrl ? `${projectUrl}.git` : ""),
    defaultBranch: env.CI_DEFAULT_BRANCH || "main",
    ...(env.CI_PIPELINE_ID ? { pipeline: env.CI_PIPELINE_ID } : {}),
  };
}

type RunCall = <T>(label: string, call: () => Promise<T>) => Promise<T>;
type ReadCall = <T>(label: string, call: () => Promise<T>) => Promise<T>;

function retryRunner(
  opts: DailySessionReplacementInputs,
): { run: RunCall; read: ReadCall } {
  const retry: DispatchRetryOpts = opts.retrySleep
    ? { sleep: opts.retrySleep }
    : {};
  const run: RunCall = (label, call) =>
    withDispatchRetry(`${opts.label} ${label}`, call, retry);

  /**
   * A read or a prune whose series ran out. Nothing has been dispatched yet, so
   * the handoff is provably undone: it leaves as unconfirmed (`75`, the pipeline
   * retries it) rather than as the raw client error a pipeline cannot act on.
   * A refusal inside the same call is still a refusal.
   */
  const read: ReadCall = async (label, call) => {
    try {
      return await run(label, call);
    } catch (error) {
      const status = dispatchErrorStatus(error);
      if (status !== null && !isRetryableDispatchError(error)) {
        // A refusal leaves no retry line, so this sentence is the whole trace
        // of what was refused: name the call and what it answered.
        throw rejected(
          opts,
          "dispatch",
          status,
          `${label} was refused (${errorMessage(error)})`,
        );
      }
      throw unconfirmed(
        opts,
        "dispatch",
        `${label} got no answer after ${DISPATCH_ATTEMPTS} tries (${
          errorMessage(error)
        }), so nothing was dispatched`,
      );
    }
  };

  return { run, read };
}

export async function dispatchDailySession(
  opts: DailySessionDispatch,
): Promise<DailySessionResult> {
  const { run, read } = retryRunner(opts);

  const existing = await read("getByName", () => opts.client.getByName(opts.name));
  const all = await read("list", () => opts.client.list());
  const old = all.filter((s) =>
    (s.name ?? "").startsWith(opts.prefix) &&
    (s.name ?? "") < opts.name &&
    daysBetween(opts.date, (s.name ?? "").replace(opts.prefix, "")) > KEEP_DAYS
  );
  for (const s of old) {
    await read(`delete ${s.id}`, () => opts.client.delete(s.id));
  }

  const base = { label: opts.label, pruned: old.length };

  if (existing && opts.join && joins(opts.join, existing.status)) {
    return {
      ...base,
      action: "join",
      id: existing.id,
      verdict: isWorkingStatus(existing.status)
        ? workingVerdict(existing.status)
        : "verified-started",
    };
  }
  if (existing && isLiveStatus(existing.status)) {
    try {
      await opts.client.prompt(existing, opts.prompt);
    } catch (error) {
      return await verifyPromptAfterFailure(opts, run, {
        pruned: base.pruned,
        error,
      });
    }
    return { ...base, action: "prompt", id: existing.id, verdict: "accepted" };
  }
  const replaced = await replaceNonLive(opts, existing, run, read);
  if (replaced.outcome !== "accepted") throw replaced.error;
  return {
    ...base,
    action: "create",
    id: replaced.id,
    verdict: replaced.verdict,
  };
}

/**
 * Delete a non-live same-day session when one was read, then create a fresh one
 * under the same name, prompt, clone, environment and day context. Never
 * prompts, and never prunes: the first dispatch owns the prune and the live
 * prompt, the watch's single replacement owns neither.
 */
async function replaceNonLive(
  opts: DailySessionReplacementInputs,
  existing: DailySessionRef | null,
  run: RunCall,
  read: ReadCall,
): Promise<
  | { outcome: "accepted"; id: string; verdict: "accepted" | "verified-started" }
  | { outcome: "refused"; error: DispatchUnconfirmedError }
  | { outcome: "unconfirmed"; error: DispatchUnconfirmedError }
> {
  if (existing) {
    try {
      await read(`delete ${existing.id}`, () => opts.client.delete(existing.id));
    } catch (error) {
      if (error instanceof DispatchUnconfirmedError) {
        return error.kind === "refused"
          ? { outcome: "refused", error }
          : { outcome: "unconfirmed", error };
      }
      throw error;
    }
  }
  try {
    const created = await opts.client.create({
      name: opts.name,
      agent: opts.agent,
      backend: "nix",
      work: { prompt: opts.prompt, context: sessionContext(opts) },
      workdir: {
        kind: "clone",
        url: opts.repoUrl,
        ref: opts.defaultBranch,
        ...(opts.workdirDepth !== undefined ? { depth: opts.workdirDepth } : {}),
      },
      ...(opts.env ? { env: opts.env } : {}),
    });
    return { outcome: "accepted", id: created.id, verdict: "accepted" };
  } catch (error) {
    return await verifyCreateAfterFailure(opts, run, error);
  }
}

/**
 * The watch-facing replacement: the shared non-live step, reduced to the
 * outcome its trace names. It never throws a runtime failure and never prompts.
 */
export async function replaceDailySession(
  opts: DailySessionReplacementInputs,
  existing: DailySessionRef | null,
): Promise<DailySessionReplaceOutcome> {
  const { run, read } = retryRunner(opts);
  const result = await replaceNonLive(opts, existing, run, read);
  return result.outcome === "accepted"
    ? { outcome: "accepted", id: result.id }
    : { outcome: result.outcome };
}

/**
 * The read taken after a `prompt` or `create` threw.
 *
 * Returns the answered sentence and whatever session the read found; throws
 * `DispatchUnconfirmedError` when the call was refused or the read cannot
 * settle whether the work started.
 */
async function readBackAfterFailure(
  opts: DailySessionReplacementInputs,
  run: RunCall,
  action: "create" | "prompt",
  error: unknown,
): Promise<{ answered: string; session: DailySessionRef | null }> {
  const status = dispatchErrorStatus(error);
  // An answer about the request itself (`401`, `403`, `404`) cannot become an
  // acceptance, so asking again is noise. A *no-answer* — a dead socket, a
  // `TypeError` — is not a refusal: nothing said no, and a read can settle what
  // the call left unknown, so it takes the read path.
  if (!isRetryableDispatchError(error) && status !== null) {
    throw rejected(
      opts,
      action,
      status,
      "the runtime refused the request, so no read was made",
    );
  }

  const answered = status === null
    ? `the call got no answer (${
      errorMessage(error)
    })`
    : `the call answered ${status}`;
  let session: DailySessionRef | null;
  try {
    session = await run("getByName", () => opts.client.getByName(opts.name));
  } catch (readError) {
    // A refusal on the read-back is still a refusal: it must reach a person on
    // its first answer, not come back as a `75` the pipeline retries twice.
    const readStatus = dispatchErrorStatus(readError);
    if (readStatus !== null && !isRetryableDispatchError(readError)) {
      throw rejected(
        opts,
        action,
        readStatus,
        `${answered} and the read-back was refused (${
          errorMessage(readError)
        })`,
      );
    }
    throw unconfirmed(
      opts,
      action,
      `${answered} and the session status could not be read (${
        errorMessage(readError)
      })`,
    );
  }
  return { answered, session };
}

function joins(join: "working" | "ran", status: string): boolean {
  return isWorkingStatus(status) ||
    (join === "ran" && (isLiveStatus(status) || isResumableStatus(status)));
}

/** The verdict for a session read back with its turn in flight. */
function workingVerdict(status: string): DispatchVerdict {
  return status === "creating" ? "verified-creating" : "verified-running";
}

async function verifyPromptAfterFailure(
  opts: DailySessionReplacementInputs,
  run: RunCall,
  failed: { pruned: number; error: unknown },
): Promise<DailySessionResult> {
  const { answered, session } = await readBackAfterFailure(
    opts,
    run,
    "prompt",
    failed.error,
  );
  if (session && isWorkingStatus(session.status)) {
    return {
      label: opts.label,
      action: "prompt",
      id: session.id,
      pruned: failed.pruned,
      verdict: workingVerdict(session.status),
    };
  }
  throw unconfirmed(
    opts,
    "prompt",
    `${answered} and ${
      session ? `the session reads ${session.status}` : "no session exists under that name"
    }, so the turn did not start`,
  );
}

async function verifyCreateAfterFailure(
  opts: DailySessionReplacementInputs,
  run: RunCall,
  error: unknown,
): Promise<
  | { outcome: "accepted"; id: string; verdict: "accepted" | "verified-started" }
  | { outcome: "refused"; error: DispatchUnconfirmedError }
  | { outcome: "unconfirmed"; error: DispatchUnconfirmedError }
> {
  let answered: string;
  let session: DailySessionRef | null;
  try {
    ({ answered, session } = await readBackAfterFailure(
      opts,
      run,
      "create",
      error,
    ));
  } catch (readError) {
    if (readError instanceof DispatchUnconfirmedError) {
      return readError.kind === "refused"
        ? { outcome: "refused", error: readError }
        : { outcome: "unconfirmed", error: readError };
    }
    throw readError;
  }
  if (session) {
    return { outcome: "accepted", id: session.id, verdict: "verified-started" };
  }
  return {
    outcome: "unconfirmed",
    error: unconfirmed(
      opts,
      "create",
      `${answered} and no session exists under that name, so the work did not start`,
    ),
  };
}

function daysBetween(a: string, b: string): number {
  const ms = Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`);
  return Math.round(ms / 86_400_000);
}
