#!/usr/bin/env node
/**
 * One line a night per project whose relay webhook GitLab could not deliver.
 *
 *   GITLAB_TOKEN=… node --experimental-strip-types \
 *     scripts/report-webhook-deliveries.ts [--group slopkit] [--hours 24]
 *
 * GitLab does not retry a delivery the relay answered 4xx or 5xx, so each one
 * is a lost label edge, merge cleanup or pipeline wake. On 2026-12-12 the relay
 * had refused 48 merge request events in under four hours (`400 body too
 * large`, agency !245 !248 !265 !288 and rig !102), going back at least two
 * days; rig !102 merged and kept its `status::` label. The relay's log said
 * `handler error BodyTooLarge` and nothing else, so nobody saw it until a person
 * opened GitLab's hook history. That history is the record this reads: it also
 * holds the deliveries that never reached the relay (a 502 or 524 in front of
 * it), which the relay's own events cannot.
 *
 *   webhook-deliveries: slopkit/agency hook=47 refused=48 (400 x48) kinds=merge_request_hooks x48 newest=2026-12-12T07:18:02Z mr=!288,!245,!248,!265
 *   webhook-deliveries: projects=104 hooks=98 refused=51 in 2 project(s) since=2026-12-11T02:00:00Z unread=0
 *
 * The job is green whatever the lines say, like `default-branch`: it exits
 * non-zero only when it could not list the group's projects at all. A hook
 * whose history could not be read is named `unread`, not counted as clean.
 *
 * A refused merge-request update that changed a `kit::*` or `status::*` label
 * is also driven once through the relay's existing `/api/redrive` route, at
 * most three a night, newest first — except in the maintenance project itself,
 * whose `stalled-merges` job already owns its own work merge requests. Each
 * candidate gets one `webhook-redrive:` outcome line beside the counts.
 */
import type { FetchImpl } from "../src/util/fetch.ts";
import { errorMessage } from "../src/errors.ts";
import { GitLabClient, type GitLabNote } from "../src/gitlab/client.ts";
import { gitlabApiUrl, gitlabToken } from "../src/gitlab/env.ts";
import { splitGroupProjects } from "../src/gitlab/group-projects.ts";
import { gitlabPages, type GitLabApiCall } from "../src/gitlab/http.ts";
import { createReportReadRetry } from "../src/gitlab/report-read.ts";
import {
  redriveEndpoint,
  requestRedrive,
} from "../src/integration/stall-redrive.ts";
import { roleDidWorkSince } from "../src/integration/unstarted-lanes.ts";
import {
  foldOutcomeReason,
  type PlannedRefusedEntry,
  planRefusedRedrives,
  refusedEntry,
  refusedLinePrefix,
  type RefusedEntry,
} from "../src/integration/webhook-redrive.ts";
import { flagValue } from "../src/util/cli-args.ts";

/** The path every enrolled project's relay hook ends in. */
export const RELAY_HOOK_PATH = "/hooks/gitlab";
/** GitLab answers 400 for a larger `per_page` on hook events. */
const EVENTS_PER_PAGE = 20;
/** At most this many pages per hook and status: 500 deliveries a night. */
const MAX_EVENT_PAGES = 25;

type Project = { id: number; path_with_namespace: string };
type Hook = { id: number; url: string };
export type HookEvent = {
  id?: number;
  created_at: string;
  trigger?: string;
  response_status?: number | string;
  request_data?: Record<string, unknown>;
};

export type HookSummary = {
  project: string;
  hookId: number;
  refused: number;
  statuses: Map<string, number>;
  kinds: Map<string, number>;
  newest: string;
  mrs: number[];
};

function count(map: Map<string, number>, key: string): void {
  map.set(key, (map.get(key) ?? 0) + 1);
}

function histogram(map: Map<string, number>): string {
  return [...map.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([key, n]) => `${key} x${n}`)
    .join(", ");
}

function eventMr(data: Record<string, unknown> | undefined): number | null {
  if (!data) return null;
  const kind = String(data.object_kind ?? "");
  const source = (kind === "merge_request"
    ? data.object_attributes
    : data.merge_request) as Record<string, unknown> | undefined;
  const iid = Number(source?.iid);
  return Number.isInteger(iid) && iid > 0 ? iid : null;
}

/** The failed deliveries of one hook, newer than `since`, as one summary. */
export function summarizeHook(
  project: string,
  hookId: number,
  events: HookEvent[],
  since: Date,
): HookSummary {
  const summary: HookSummary = {
    project,
    hookId,
    refused: 0,
    statuses: new Map(),
    kinds: new Map(),
    newest: "",
    mrs: [],
  };
  for (const event of events) {
    if (Date.parse(event.created_at) < since.getTime()) continue;
    summary.refused += 1;
    count(summary.statuses, String(event.response_status ?? "?"));
    count(summary.kinds, event.trigger ?? "?");
    if (event.created_at > summary.newest) summary.newest = event.created_at;
    const mr = eventMr(event.request_data);
    if (mr && !summary.mrs.includes(mr) && summary.mrs.length < 8) {
      summary.mrs.push(mr);
    }
  }
  return summary;
}

export function renderHookLine(summary: HookSummary): string {
  const kinds = histogram(summary.kinds).replaceAll(", ", ",");
  return `webhook-deliveries: ${summary.project} hook=${summary.hookId}` +
    ` refused=${summary.refused} (${histogram(summary.statuses)})` +
    ` kinds=${kinds} newest=${summary.newest.replace(/\.\d+Z$/, "Z")}` +
    (summary.mrs.length ? ` mr=${summary.mrs.map((m) => `!${m}`).join(",")}` : "");
}

type Read<T> = { ok: true; value: T } | { ok: false; message: string };

async function read<T>(fn: () => Promise<T>): Promise<Read<T>> {
  try {
    return { ok: true, value: await fn() };
  } catch (error) {
    return { ok: false, message: errorMessage(error) };
  }
}

type ProjectListing = { projects: Project[]; shared: Project[] };

function listProjects(api: GitLabApiCall, group: string): Promise<Read<ProjectListing>> {
  return read(async () => {
    const { items } = await gitlabPages<Project>({
      ...api,
      path: `/groups/${encodeURIComponent(group)}/projects` +
        "?include_subgroups=true&archived=false&per_page=100&with_shared=false",
      pageSize: 100,
      error: `list ${group} projects`,
    });
    return splitGroupProjects(items, group);
  });
}

function listHooks(api: GitLabApiCall, projectId: number): Promise<Read<Hook[]>> {
  return read(async () =>
    (await gitlabPages<Hook>({
      ...api,
      path: `/projects/${projectId}/hooks?per_page=100`,
      pageSize: 100,
      error: `list hooks of ${projectId}`,
    })).items
  );
}

/** Failed deliveries newest first, read until they are older than `since`. */
function failedEvents(
  api: GitLabApiCall,
  projectId: number,
  hookId: number,
  since: Date,
): Promise<Read<HookEvent[]>> {
  const olderThanSince = (batch: readonly unknown[]) => {
    const oldest = (batch.at(-1) as HookEvent | undefined)?.created_at;
    return !oldest || Date.parse(oldest) < since.getTime();
  };
  return read(async () => {
    const all: HookEvent[] = [];
    for (const status of ["client_failure", "server_failure"]) {
      const { items } = await gitlabPages<HookEvent>({
        ...api,
        path: `/projects/${projectId}/hooks/${hookId}/events` +
          `?status=${status}&per_page=` + String(EVENTS_PER_PAGE),
        pageSize: EVENTS_PER_PAGE,
        maxPages: MAX_EVENT_PAGES,
        until: olderThanSince,
        error: `read ${status} deliveries of hook ${hookId}`,
      });
      all.push(...items);
    }
    return all;
  });
}

/** How many projects are read at once. */
const PROJECT_CONCURRENCY = 6;

/** `fn` over `items`, at most `limit` at a time, results in input order. */
export async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = Array.from({ length: items.length });
  let next = 0;
  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (next < items.length) {
        const index = next++;
        results[index] = await fn(items[index] as T);
      }
    },
  );
  await Promise.all(workers);
  return results;
}

type ProjectResult = {
  hooks: number;
  refused: number;
  unread: number;
  lines: string[];
  entries: RefusedEntry[];
};

async function readProject(
  api: GitLabApiCall,
  project: Project,
  since: Date,
): Promise<ProjectResult> {
  const result: ProjectResult = {
    hooks: 0,
    refused: 0,
    unread: 0,
    lines: [],
    entries: [],
  };
  const list = await listHooks(api, project.id);
  if (!list.ok) {
    result.unread += 1;
    result.lines.push(
      `webhook-deliveries: ${project.path_with_namespace} unread hooks: ${list.message}`,
    );
    return result;
  }
  for (const hook of list.value) {
    if (!hook.url.split("?")[0]?.endsWith(RELAY_HOOK_PATH)) continue;
    result.hooks += 1;
    const events = await failedEvents(api, project.id, hook.id, since);
    if (!events.ok) {
      result.unread += 1;
      result.lines.push(
        `webhook-deliveries: ${project.path_with_namespace} hook=${hook.id} unread: ${events.message}`,
      );
      continue;
    }
    const summary = summarizeHook(
      project.path_with_namespace,
      hook.id,
      events.value,
      since,
    );
    if (!summary.refused) continue;
    result.refused += summary.refused;
    result.lines.push(renderHookLine(summary));
    for (const event of events.value) {
      if (Date.parse(event.created_at) < since.getTime()) continue;
      const entry = refusedEntry({
        projectId: String(project.id),
        project: project.path_with_namespace,
        hookId: hook.id,
        event,
      });
      if (entry) result.entries.push(entry);
    }
  }
  return result;
}

/** A skipped or deferred entry's trace line. */
function plannedLine(entry: PlannedRefusedEntry): string {
  const outcome = entry.disposition === "deferred" ? "deferred" : "skipped";
  return `${refusedLinePrefix(entry)} ${outcome}: ${entry.reason ?? ""}`;
}

type RedriveContext = {
  api: GitLabApiCall;
  env: NodeJS.ProcessEnv;
  fetchImpl: FetchImpl;
  log: (line: string) => void;
};

/**
 * Drive tonight's refused label edges, at most three, through the relay's
 * re-drive route. Everything that refuses a drive — a person's label, no named
 * role, the maintenance project, an unreadable note read or the relay itself —
 * is a named trace line, never a failed job.
 */
async function redriveRefused(
  ctx: RedriveContext,
  projects: readonly Project[],
  entries: readonly RefusedEntry[],
): Promise<void> {
  if (entries.length === 0) return;
  const { api, env, log } = ctx;
  const rawMaintenanceId = (env.CI_PROJECT_ID || "").trim();
  const maintenanceId = /^\d+$/.test(rawMaintenanceId)
    ? rawMaintenanceId
    : null;
  const maintenanceListed = maintenanceId !== null &&
    projects.some((project) => String(project.id) === maintenanceId);
  const plan = planRefusedRedrives({
    entries,
    // An unidentifiable maintenance project excludes nothing: the caller below
    // drives nothing and says it cannot tell which project is its own.
    maintenanceProjectId: maintenanceListed ? maintenanceId : null,
  });
  const endpoint = redriveEndpoint(env.KIT_WEBHOOK_URL);
  const relayToken = (env.KIT_WEBHOOK_TOKEN || "").trim();
  const cannotAct = endpoint === null
    ? "relay URL unset or carries no hook path (KIT_WEBHOOK_URL)"
    : !relayToken
    ? "KIT_WEBHOOK_TOKEN unset"
    : maintenanceId === null
    ? "CI_PROJECT_ID unset or not the numeric project id"
    : "";
  const cannotTell = maintenanceId !== null && !maintenanceListed;

  if (plan.drives.length === 0) {
    // Only named skips: a quiet night, or one whose refusals name no role.
    for (const entry of plan.entries) log(plannedLine(entry));
    return;
  }
  if (cannotTell) {
    for (const entry of plan.entries) {
      if (entry.disposition === "skip") log(plannedLine(entry));
    }
    log(
      `webhook-redrive: cannot tell which project is its own` +
        ` (CI_PROJECT_ID ${maintenanceId} not in group listing)`,
    );
    return;
  }
  if (cannotAct !== "") {
    for (const entry of plan.entries) {
      if (entry.disposition === "skip") log(plannedLine(entry));
    }
    log(`webhook-redrive: cannot act (${cannotAct})`);
    return;
  }
  if (endpoint === null) return;
  const clients = new Map<string, GitLabClient>();
  for (const entry of plan.entries) {
    if (entry.disposition !== "drive") {
      log(plannedLine(entry));
      continue;
    }
    const role = entry.role;
    if (role === null) continue;
    let client = clients.get(entry.projectId);
    if (!client) {
      client = new GitLabClient({
        apiUrl: api.apiUrl,
        projectId: entry.projectId,
        token: api.token,
        fetchFn: api.fetchFn,
        ...(api.retry ? { retry: api.retry } : {}),
      });
      clients.set(entry.projectId, client);
    }
    let notes: GitLabNote[];
    try {
      notes = await client.listMrNotesSince(entry.mrIid, entry.eventAt);
    } catch (error) {
      log(
        `${refusedLinePrefix(entry)} skipped: notes unreadable` +
          ` (${foldOutcomeReason(errorMessage(error), relayToken)})`,
      );
      continue;
    }
    if (roleDidWorkSince(notes, role, entry.eventAt)) {
      log(`${refusedLinePrefix(entry)} skipped: role already reported`);
      continue;
    }
    const answer = await requestRedrive({
      endpoint,
      token: relayToken,
      projectId: entry.projectId,
      key: { iid: entry.mrIid, role },
      ...(ctx.fetchImpl ? { fetchImpl: ctx.fetchImpl } : {}),
    });
    if (answer.outcome === "sent") {
      log(`${refusedLinePrefix(entry)} sent`);
    } else {
      log(
        `${refusedLinePrefix(entry)} ${answer.outcome}:` +
          ` ${foldOutcomeReason(answer.reason, relayToken)}`,
      );
    }
  }
}

export async function main(opts: {
  args: string[];
  env: NodeJS.ProcessEnv;
  fetchImpl: FetchImpl;
  now?: Date;
  log?: (line: string) => void;
  logError?: (line: string) => void;
  /** Injectable wait and jitter for the read retry, for tests. */
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}): Promise<number> {
  const log = opts.log ?? console.log;
  const logError = opts.logError ?? console.error;
  const token = gitlabToken(opts.env);
  if (!token) {
    logError("report-webhook-deliveries: GITLAB_TOKEN is required");
    return 1;
  }
  const group = flagValue(opts.args, "group") ??
    opts.env.CI_PROJECT_ROOT_NAMESPACE ?? "slopkit";
  const hours = Number(flagValue(opts.args, "hours") ?? "24");
  if (!Number.isFinite(hours) || hours <= 0) {
    logError(`report-webhook-deliveries: --hours must be a positive number`);
    return 1;
  }
  const now = opts.now ?? new Date();
  const since = new Date(now.getTime() - hours * 3_600_000);
  const retry = createReportReadRetry({
    log: (line) => log(line),
    ...(opts.sleep ? { sleep: opts.sleep } : {}),
    ...(opts.random ? { random: opts.random } : {}),
  });
  const api: GitLabApiCall = {
    apiUrl: gitlabApiUrl(opts.env, "pipeline"),
    token,
    fetchFn: opts.fetchImpl,
    retry,
  };

  const listing = await listProjects(api, group);
  if (!listing.ok) {
    logError(
      `report-webhook-deliveries: could not list ${group}: ${listing.message}`,
    );
    return 1;
  }
  const { projects, shared } = listing.value;

  // Projects are read a few at a time: one at a time took over ten minutes
  // for a hundred projects. Lines are printed in project order regardless.
  const results = await mapLimit(
    projects,
    PROJECT_CONCURRENCY,
    (project) => readProject(api, project, since),
  );
  let hooks = 0;
  let refused = 0;
  let unread = 0;
  let failing = 0;
  for (const result of results) {
    hooks += result.hooks;
    unread += result.unread;
    refused += result.refused;
    if (result.refused) failing += 1;
    for (const line of result.lines) log(line);
  }
  for (const project of shared) {
    log(
      `webhook-deliveries: skip shared project=${project.path_with_namespace}` +
        ` (not a project of group ${group})`,
    );
  }
  await redriveRefused(
    {
      api,
      env: opts.env,
      fetchImpl: opts.fetchImpl,
      log,
    },
    projects,
    results.flatMap((result) => result.entries),
  );
  log(
    `webhook-deliveries: projects=${projects.length} shared=${shared.length}` +
      ` hooks=${hooks} refused=${refused} in ${failing} project(s)` +
      ` since=${since.toISOString().replace(/\.\d+Z$/, "Z")} unread=${unread}`,
  );
  return 0;
}

if (import.meta.main) {
  try {
    process.exitCode = await main({
      args: process.argv.slice(2),
      env: process.env,
      fetchImpl: fetch,
    });
  } catch (error) {
    console.error(errorMessage(error));
    process.exitCode = 1;
  }
}
