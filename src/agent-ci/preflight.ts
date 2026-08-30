/**
 * Preflight for agent runs — skip re-entry loops and build MR context
 * for the agent prompt when a run (or re-run) proceeds.
 *
 * Still recognizes historical `kit:agent:*` CI job names when scanning
 * MR pipelines; new work uses the relay worker queue.
 */

export type PipelineJob = {
  id: number;
  name: string;
  status: string;
  finished_at: string | null;
  created_at?: string;
};

export type LabelEventWithUser = {
  action: "add" | "remove";
  label: string;
  createdAt: string;
  user?: { username?: string; bot?: boolean } | null;
};

export type MrSnapshot = {
  title: string;
  labels: string[];
  description: string;
  webUrl?: string;
};

export type MrNote = {
  id: number;
  body: string;
  createdAt: string;
  author?: string;
  system?: boolean;
};

export type MrCommit = {
  shortId: string;
  title: string;
  authoredDate: string;
  authorName: string;
};

export type PreflightInput = {
  role: string;
  currentJobId?: number;
  jobs: PipelineJob[];
  labelEvents: LabelEventWithUser[];
  mr: MrSnapshot;
  notes: MrNote[];
  commits: MrCommit[];
  baseMessage: string;
  now?: Date;
};

export type PreflightDecision =
  | { skip: true; reason: string }
  | { skip: false; message: string; priorSuccessAt: string | null };

const BOT_USERNAME =
  /(?:^|_)bot(?:_|$)|_bot_|project_\d+_bot|group_\d+_bot/i;

export function agentJobName(role: string): string {
  return `kit:agent:${role}`;
}

export function isBotUser(
  user?: { username?: string; bot?: boolean } | null,
): boolean {
  if (!user) return false;
  if (user.bot === true) return true;
  const name = user.username || "";
  if (/^kit-[a-z0-9-]+$/i.test(name)) return true;
  return BOT_USERNAME.test(name);
}

/** Label changes that mean a human wants another agent pass. */
export function isAgentRelevantLabel(label: string): boolean {
  return label.startsWith("status::") || label.startsWith("kit::");
}

const IN_FLIGHT = new Set([
  "created",
  "pending",
  "preparing",
  "waiting_for_resource",
  "running",
]);

export function lastSuccessfulAgentJob(
  jobs: PipelineJob[],
  role: string,
  currentJobId?: number,
): PipelineJob | null {
  const name = agentJobName(role);
  const successes = jobs
    .filter((j) =>
      j.name === name &&
      j.status === "success" &&
      j.finished_at &&
      (currentJobId === undefined || j.id !== currentJobId)
    )
    .sort((a, b) =>
      (b.finished_at || "").localeCompare(a.finished_at || "")
    );
  return successes[0] ?? null;
}

/** Another kit:agent:{role} job still queued/running (not this job). */
export function inFlightAgentJob(
  jobs: PipelineJob[],
  role: string,
  currentJobId?: number,
): PipelineJob | null {
  const name = agentJobName(role);
  const inflight = jobs
    .filter((j) =>
      j.name === name &&
      IN_FLIGHT.has(j.status) &&
      (currentJobId === undefined || j.id !== currentJobId)
    )
    .sort((a, b) =>
      (b.created_at || b.finished_at || "").localeCompare(
        a.created_at || a.finished_at || "",
      )
    );
  return inflight[0] ?? null;
}

export function humanLabelChangeAfter(
  events: LabelEventWithUser[],
  afterIso: string,
): LabelEventWithUser | null {
  const sorted = [...events].sort((a, b) =>
    a.createdAt.localeCompare(b.createdAt)
  );
  for (const event of sorted) {
    if (event.createdAt <= afterIso) continue;
    if (event.action !== "add" && event.action !== "remove") continue;
    if (!isAgentRelevantLabel(event.label)) continue;
    if (isBotUser(event.user)) continue;
    return event;
  }
  return null;
}

/** Non-system note from a human after a timestamp (unlocks agent re-run). */
export function humanNoteAfter(
  notes: MrNote[],
  afterIso: string,
): MrNote | null {
  const sorted = [...notes].sort((a, b) =>
    a.createdAt.localeCompare(b.createdAt)
  );
  for (const note of sorted) {
    if (note.system) continue;
    if (note.createdAt <= afterIso) continue;
    if (isBotUser({ username: note.author })) continue;
    if (!(note.body || "").trim()) continue;
    return note;
  }
  return null;
}

export function decidePreflight(input: PreflightInput): PreflightDecision {
  const prior = lastSuccessfulAgentJob(
    input.jobs,
    input.role,
    input.currentJobId,
  );
  const inflight = inFlightAgentJob(
    input.jobs,
    input.role,
    input.currentJobId,
  );

  if (prior?.finished_at) {
    const humanLabel = humanLabelChangeAfter(
      input.labelEvents,
      prior.finished_at,
    );
    const humanNote = humanNoteAfter(input.notes, prior.finished_at);
    if (!humanLabel && !humanNote) {
      return {
        skip: true,
        reason:
          `kit:agent:${input.role} already succeeded at ${prior.finished_at} (job #${prior.id}); no human status/kit label change or MR note since — skipping to avoid a loop`,
      };
    }
  }

  if (inflight) {
    const since = inflight.created_at || inflight.finished_at || "";
    const humanLabel = since
      ? humanLabelChangeAfter(input.labelEvents, since)
      : null;
    const humanNote = since ? humanNoteAfter(input.notes, since) : null;
    if (!humanLabel && !humanNote) {
      return {
        skip: true,
        reason:
          `kit:agent:${input.role} already ${inflight.status} (job #${inflight.id}); skipping concurrent re-entry`,
      };
    }
  }

  return {
    skip: false,
    priorSuccessAt: prior?.finished_at ?? null,
    message: buildAgentMessage({
      baseMessage: input.baseMessage,
      role: input.role,
      mr: input.mr,
      notes: input.notes,
      commits: input.commits,
      priorSuccessAt: prior?.finished_at ?? null,
      priorJobId: prior?.id ?? null,
      labelEvents: input.labelEvents,
    }),
  };
}

export function buildAgentMessage(args: {
  baseMessage: string;
  role: string;
  mr: MrSnapshot;
  notes: MrNote[];
  commits: MrCommit[];
  priorSuccessAt: string | null;
  priorJobId: number | null;
  labelEvents: LabelEventWithUser[];
}): string {
  const lines: string[] = [args.baseMessage.trim(), "", "## MR context"];
  lines.push(`- Role: ${args.role}`);
  lines.push(`- Title: ${args.mr.title}`);
  if (args.mr.webUrl) lines.push(`- URL: ${args.mr.webUrl}`);
  lines.push(
    `- Labels: ${args.mr.labels.length ? args.mr.labels.join(", ") : "(none)"}`,
  );
  if (args.priorSuccessAt) {
    lines.push(
      `- Re-run: previous kit:agent:${args.role} succeeded at ${args.priorSuccessAt}` +
        (args.priorJobId ? ` (job #${args.priorJobId})` : "") +
        ". A human changed status/kit labels or commented since then — continue from that; do not redo discovery already reflected below.",
    );
  } else {
    lines.push("- First run for this role on this MR (no prior success).");
  }

  const desc = (args.mr.description || "").trim();
  if (desc) {
    lines.push("", "### Description (truncated)", truncate(desc, 1500));
  }

  const recentLabels = [...args.labelEvents]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 12);
  if (recentLabels.length) {
    lines.push("", "### Recent label events");
    for (const e of recentLabels) {
      const who = e.user?.username || (isBotUser(e.user) ? "bot" : "unknown");
      lines.push(
        `- ${e.createdAt} ${e.action} \`${e.label}\` by ${who}${
          isBotUser(e.user) ? " (bot)" : ""
        }`,
      );
    }
  }

  const userNotes = args.notes
    .filter((n) => !n.system && (n.body || "").trim())
    .slice(0, 8);
  if (userNotes.length) {
    lines.push("", "### Recent MR notes");
    for (const n of userNotes) {
      lines.push(
        `- ${n.createdAt} @${n.author || "unknown"}: ${
          truncate(n.body.trim(), 400)
        }`,
      );
    }
  }

  if (args.commits.length) {
    lines.push("", "### Recent commits on MR");
    for (const c of args.commits.slice(0, 8)) {
      lines.push(
        `- ${c.shortId} ${c.title} (${c.authorName}, ${c.authoredDate})`,
      );
    }
  }

  lines.push(
    "",
    "Use this context first. Only call tools when you need something not covered here or to apply changes.",
  );
  return lines.join("\n");
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}

export type GitLabFetchEnv = {
  apiUrl: string;
  token: string;
  projectId: string;
  mrIid: number;
};

async function apiJson<T>(
  env: GitLabFetchEnv,
  path: string,
): Promise<T> {
  const res = await fetch(`${env.apiUrl}${path}`, {
    headers: {
      "PRIVATE-TOKEN": env.token,
      Accept: "application/json",
    },
  });
  if (!res.ok) {
    throw new Error(`GET ${path} → ${res.status}: ${await res.text()}`);
  }
  return await res.json() as T;
}

/** Collect agent-named jobs across recent MR pipelines. */
export async function fetchMrAgentJobs(
  env: GitLabFetchEnv,
  role: string,
  maxPipelines = 20,
): Promise<PipelineJob[]> {
  const pipelines = await apiJson<Array<{ id: number }>>(
    env,
    `/projects/${encodeURIComponent(env.projectId)}/merge_requests/${env.mrIid}/pipelines?per_page=${maxPipelines}`,
  );
  const name = agentJobName(role);
  const jobs: PipelineJob[] = [];
  for (const p of pipelines) {
    const pipeJobs = await apiJson<PipelineJob[]>(
      env,
      `/projects/${encodeURIComponent(env.projectId)}/pipelines/${p.id}/jobs`,
    );
    for (const j of pipeJobs) {
      if (j.name === name) jobs.push(j);
    }
  }
  return jobs;
}

/**
 * Success jobs that only printed preflight `skip:` must not latch the loop gate.
 * Prefer jobs whose log shows a flue launch; if the log is unavailable, keep the job.
 */
export function traceIndicatesAgentRun(text: string): boolean {
  if (text.includes("flue conversation id=")) return true;
  // Job traces are timestamp-prefixed (`… 01O skip: …`), not bare newlines.
  if (/\bskip:/.test(text)) return false;
  return true;
}

export async function jobTraceIndicatesAgentRun(
  env: GitLabFetchEnv,
  jobId: number,
): Promise<boolean> {
  const res = await fetch(
    `${env.apiUrl}/projects/${
      encodeURIComponent(env.projectId)
    }/jobs/${jobId}/trace`,
    {
      headers: {
        "PRIVATE-TOKEN": env.token,
        Accept: "text/plain",
      },
    },
  );
  if (!res.ok) {
    // Fail open: treat as a real run so we still skip loops if traces are gated.
    return true;
  }
  return traceIndicatesAgentRun(await res.text());
}

export async function filterRealSuccessfulAgentJobs(
  env: GitLabFetchEnv,
  jobs: PipelineJob[],
  role: string,
  currentJobId?: number,
): Promise<PipelineJob[]> {
  const candidates = jobs
    .filter((j) =>
      j.name === agentJobName(role) &&
      j.status === "success" &&
      j.finished_at &&
      (currentJobId === undefined || j.id !== currentJobId)
    )
    .sort((a, b) =>
      (b.finished_at || "").localeCompare(a.finished_at || "")
    );
  const real: PipelineJob[] = [];
  for (const job of candidates) {
    if (await jobTraceIndicatesAgentRun(env, job.id)) real.push(job);
  }
  return real;
}

export async function fetchMrLabelEventsWithUsers(
  env: GitLabFetchEnv,
): Promise<LabelEventWithUser[]> {
  const raw = await apiJson<
    Array<{
      action: string;
      created_at: string;
      label?: { name?: string } | null;
      user?: { username?: string; bot?: boolean } | null;
    }>
  >(
    env,
    `/projects/${
      encodeURIComponent(env.projectId)
    }/merge_requests/${env.mrIid}/resource_label_events?per_page=100`,
  );
  return raw
    .filter((e) =>
      e.label?.name && (e.action === "add" || e.action === "remove")
    )
    .map((e) => ({
      action: e.action as "add" | "remove",
      label: e.label!.name!,
      createdAt: e.created_at,
      user: e.user ?? null,
    }));
}

export async function fetchMrSnapshot(env: GitLabFetchEnv): Promise<MrSnapshot> {
  const mr = await apiJson<{
    title: string;
    labels?: string[];
    description?: string;
    web_url?: string;
  }>(
    env,
    `/projects/${
      encodeURIComponent(env.projectId)
    }/merge_requests/${env.mrIid}`,
  );
  return {
    title: mr.title || "",
    labels: mr.labels ?? [],
    description: mr.description || "",
    webUrl: mr.web_url,
  };
}

export async function fetchMrNotes(env: GitLabFetchEnv): Promise<MrNote[]> {
  const raw = await apiJson<
    Array<{
      id: number;
      body: string;
      created_at: string;
      system?: boolean;
      author?: { username?: string };
    }>
  >(
    env,
    `/projects/${
      encodeURIComponent(env.projectId)
    }/merge_requests/${env.mrIid}/notes?sort=desc&per_page=15`,
  );
  return raw.map((n) => ({
    id: n.id,
    body: n.body || "",
    createdAt: n.created_at,
    author: n.author?.username,
    system: n.system,
  }));
}

export async function fetchMrCommits(env: GitLabFetchEnv): Promise<MrCommit[]> {
  const raw = await apiJson<
    Array<{
      short_id: string;
      title: string;
      authored_date: string;
      author_name: string;
    }>
  >(
    env,
    `/projects/${
      encodeURIComponent(env.projectId)
    }/merge_requests/${env.mrIid}/commits?per_page=8`,
  );
  return raw.map((c) => ({
    shortId: c.short_id,
    title: c.title,
    authoredDate: c.authored_date,
    authorName: c.author_name,
  }));
}

export async function gatherPreflightFromGitLab(args: {
  env: GitLabFetchEnv;
  role: string;
  currentJobId?: number;
  baseMessage: string;
}): Promise<PreflightDecision> {
  const [allJobs, labelEvents, mr, notes, commits] = await Promise.all([
    fetchMrAgentJobs(args.env, args.role),
    fetchMrLabelEventsWithUsers(args.env),
    fetchMrSnapshot(args.env),
    fetchMrNotes(args.env),
    fetchMrCommits(args.env),
  ]);
  const realSuccesses = await filterRealSuccessfulAgentJobs(
    args.env,
    allJobs,
    args.role,
    args.currentJobId,
  );
  // Keep in-flight jobs; replace success list with trace-verified successes only.
  const jobs = [
    ...allJobs.filter((j) => j.status !== "success"),
    ...realSuccesses,
  ];
  return decidePreflight({
    role: args.role,
    currentJobId: args.currentJobId,
    jobs,
    labelEvents,
    mr,
    notes,
    commits,
    baseMessage: args.baseMessage,
  });
}
