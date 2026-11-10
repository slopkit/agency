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
 */
import { withDispatchRetry, type DispatchRetryOpts } from "./dispatch-retry.ts";
import { isLiveStatus } from "./session.ts";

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
  /** The wait between retries; a test injects a no-op (production: 10 s, 30 s). */
  retrySleep?: (ms: number) => Promise<void>;
};

export async function dispatchDailySession(
  opts: DailySessionDispatch,
): Promise<{ action: "create" | "prompt"; id: string; pruned: number }> {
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

  if (existing && isLiveStatus(existing.status)) {
    await opts.client.prompt(existing, opts.prompt);
    return { action: "prompt", id: existing.id, pruned: old.length };
  }
  if (existing) {
    await run(`delete ${existing.id}`, () => opts.client.delete(existing.id));
  }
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
  return { action: "create", id: created.id, pruned: old.length };
}

function daysBetween(a: string, b: string): number {
  const ms = Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`);
  return Math.round(ms / 86_400_000);
}
