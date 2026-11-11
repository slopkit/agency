/**
 * The one dispatch algorithm behind a daily role session (guardian, janitor,
 * steward).
 *
 * Every daily role does the same thing to the supervisor: find this run's
 * session by name, prune that role's runs older than a week, prompt the session
 * when it is still live, and otherwise replace it. The scope differs (per
 * project or per instance), the prompt and `work.context` differ, and nothing
 * else does — so the order of the calls is written once here.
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
 */
import {
  dispatchErrorStatus,
  isRetryableDispatchError,
  withDispatchRetry,
  type DispatchRetryOpts,
} from "./dispatch-retry.ts";
import { isLiveStatus, isWorkingStatus } from "./session.ts";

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
 * a read taken after the call threw, and says what the runtime answered about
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
  action: "create" | "prompt";
  id: string;
  pruned: number;
  verdict: DispatchVerdict;
};

/**
 * A dispatch that cannot say the turn started. The message is the job's failure
 * line: session name, pipeline, and what the runtime answered (or that its
 * status could not be read).
 */
export class DispatchUnconfirmedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DispatchUnconfirmedError";
  }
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
  /** The runtime's `work.context`, i.e. the agent's initial data. */
  context: Record<string, unknown>;
  repoUrl: string;
  defaultBranch: string;
  /** Clone depth; `0` is a full clone. Omitted keeps the runtime default. */
  workdirDepth?: number;
  /** Extra env merged into the session service (Rig create-env support). */
  env?: Record<string, string>;
  /** The CI pipeline that dispatched this run, named in a failure line. */
  pipeline?: string;
  /** The wait between retries; a test injects a no-op (production: 10 s, 30 s). */
  retrySleep?: (ms: number) => Promise<void>;
};

/** The line a reader gets when the runtime may or may not have taken the work. */
function unconfirmed(
  opts: DailySessionDispatch,
  action: "create" | "prompt",
  detail: string,
): DispatchUnconfirmedError {
  return new DispatchUnconfirmedError(
    `${opts.label} ${action} unconfirmed session=${opts.name}${pipelineTag(opts)}: ${detail}`,
  );
}

/** The line a reader gets when the runtime answered about the request itself. */
function rejected(
  opts: DailySessionDispatch,
  action: "create" | "prompt",
  status: number | null,
  detail: string,
): DispatchUnconfirmedError {
  return new DispatchUnconfirmedError(
    `${opts.label} ${action} rejected session=${opts.name}${pipelineTag(opts)} status=${status ?? "unknown"}: ${detail}`,
  );
}

function pipelineTag(opts: DailySessionDispatch): string {
  return opts.pipeline ? ` pipeline=${opts.pipeline}` : "";
}

export async function dispatchDailySession(
  opts: DailySessionDispatch,
): Promise<DailySessionResult> {
  const retry: DispatchRetryOpts = opts.retrySleep
    ? { sleep: opts.retrySleep }
    : {};
  const run = <T>(label: string, call: () => Promise<T>): Promise<T> =>
    withDispatchRetry(`${opts.label} ${label}`, call, retry);

  const existing = await run("getByName", () => opts.client.getByName(opts.name));
  const all = await run("list", () => opts.client.list());
  const old = all.filter((s) =>
    (s.name ?? "").startsWith(opts.prefix) &&
    (s.name ?? "") < opts.name &&
    daysBetween(opts.date, (s.name ?? "").replace(opts.prefix, "")) > KEEP_DAYS
  );
  for (const s of old) {
    await run(`delete ${s.id}`, () => opts.client.delete(s.id));
  }

  const base = { label: opts.label, pruned: old.length };

  if (existing && isLiveStatus(existing.status)) {
    try {
      await opts.client.prompt(existing, opts.prompt);
    } catch (error) {
      return await verifyAfterFailure(opts, run, {
        action: "prompt",
        pruned: base.pruned,
        error,
      });
    }
    return { ...base, action: "prompt", id: existing.id, verdict: "accepted" };
  }
  if (existing) {
    await run(`delete ${existing.id}`, () => opts.client.delete(existing.id));
  }
  try {
    const created = await opts.client.create({
      name: opts.name,
      agent: opts.agent,
      backend: "nix",
      work: { prompt: opts.prompt, context: opts.context },
      workdir: {
        kind: "clone",
        url: opts.repoUrl,
        ref: opts.defaultBranch,
        ...(opts.workdirDepth !== undefined ? { depth: opts.workdirDepth } : {}),
      },
      ...(opts.env ? { env: opts.env } : {}),
    });
    return { ...base, action: "create", id: created.id, verdict: "accepted" };
  } catch (error) {
    return await verifyAfterFailure(opts, run, {
      action: "create",
      pruned: base.pruned,
      error,
    });
  }
}

/**
 * The read taken after a `prompt` or `create` threw.
 *
 * Returns a result when the read turns the failure into a verified dispatch and
 * throws `DispatchUnconfirmedError` when it does not. The call is never
 * repeated: the read is the only new request.
 */
async function verifyAfterFailure(
  opts: DailySessionDispatch,
  run: <T>(label: string, call: () => Promise<T>) => Promise<T>,
  failed: {
    action: "create" | "prompt";
    pruned: number;
    error: unknown;
  },
): Promise<DailySessionResult> {
  const { action } = failed;
  const status = dispatchErrorStatus(failed.error);
  // An answer about the request itself (`401`, `403`, `404`) cannot become an
  // acceptance, so asking again is noise. A *no-answer* — a dead socket, a
  // TypeError — is not a refusal: nothing said no, and a read can settle what
  // the call left unknown, so it takes the read path.
  if (!isRetryableDispatchError(failed.error) && status !== null) {
    throw rejected(
      opts,
      action,
      status,
      "the runtime refused the request, so no read was made",
    );
  }

  const answered = status === null
    ? `the call got no answer (${
      failed.error instanceof Error ? failed.error.message : String(failed.error)
    })`
    : `the call answered ${status}`;
  let session: DailySessionRef | null;
  try {
    session = await run("getByName", () => opts.client.getByName(opts.name));
  } catch (readError) {
    throw unconfirmed(
      opts,
      action,
      `${answered} and the session status could not be read (${
        readError instanceof Error ? readError.message : String(readError)
      })`,
    );
  }

  if (action === "prompt") {
    if (session && isWorkingStatus(session.status)) {
      return {
        label: opts.label,
        action,
        id: session.id,
        pruned: failed.pruned,
        verdict: session.status === "creating"
          ? "verified-creating"
          : "verified-running",
      };
    }
    throw unconfirmed(
      opts,
      action,
      `${answered} and ${
        session ? `the session reads ${session.status}` : "no session exists under that name"
      }, so the turn did not start`,
    );
  }

  if (session) {
    return {
      label: opts.label,
      action,
      id: session.id,
      pruned: failed.pruned,
      verdict: "verified-started",
    };
  }
  throw unconfirmed(
    opts,
    action,
    `${answered} and no session exists under that name, so the work did not start`,
  );
}

function daysBetween(a: string, b: string): number {
  const ms = Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`);
  return Math.round(ms / 86_400_000);
}
