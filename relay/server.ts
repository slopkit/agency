import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { Pool } from "pg";
import { resolveDispatchRoles } from "../src/dispatch/resolve-roles.ts";
import {
  enqueueJob as queueEnqueueJob,
  type EnqueueJobInput,
  type QueueDb,
} from "../src/queue/jobs.ts";
import { markColdStartHint as defaultMarkColdStartHint } from "../src/sandbox/cold-start.ts";
import { buildSplitModeMessage } from "../src/worker/split-message.ts";

export type TriggerVars = Record<string, string>;

export type EnqueueFn = (job: EnqueueJobInput) => Promise<{ id: string }>;

export type FetchPreviousNoteAuthorFn = (opts: {
  gitlabUrl: string;
  projectId: string;
  token: string;
  mrIid: number;
  currentNoteId?: number;
}) => Promise<string | null>;

export type MarkColdStartHintFn = (
  projectId: string,
  mrIid: number,
) => void | Promise<void>;

export type RelayDeps = {
  enqueueJob?: EnqueueFn;
  fetchPreviousNoteAuthor?: FetchPreviousNoteAuthorFn;
  markColdStartHint?: MarkColdStartHintFn;
  createProjectPipeline?: typeof createProjectPipeline;
};

const BOT_USERNAME = /(?:^|_)bot(?:_|$)|_bot_|project_\d+_bot|group_\d+_bot/i;

function isBotUsername(username: string | undefined): boolean {
  return !!username &&
    (BOT_USERNAME.test(username) || /^kit-[a-z0-9-]+$/i.test(username));
}

function labelTitles(labels: unknown): string[] {
  if (!Array.isArray(labels)) return [];
  return labels
    .map((l) => {
      if (typeof l === "string") return l;
      const o = l as { title?: string; name?: string };
      return o.title || o.name || "";
    })
    .filter(Boolean);
}

function labelDelta(event: unknown): { added: string[]; removed: string[] } {
  if (!event || typeof event !== "object") return { added: [], removed: [] };
  const changes = (event as Record<string, unknown>).changes as
    | { labels?: { previous?: unknown; current?: unknown } }
    | undefined;
  if (!changes?.labels) return { added: [], removed: [] };
  const prev = new Set(labelTitles(changes.labels.previous));
  const curr = new Set(labelTitles(changes.labels.current));
  return {
    added: [...curr].filter((l) => !prev.has(l)),
    removed: [...prev].filter((l) => !curr.has(l)),
  };
}

/** Stale `next::*` labels from the old CI dispatch path — ignore if alone. */
const LEGACY_NEXT_PREFIX = "next::";

/**
 * True when an MR update's label delta is only legacy next::* add/remove.
 * Those must not enqueue agent work.
 */
export function isOnlyNextLabelChange(event: unknown): boolean {
  const { added, removed } = labelDelta(event);
  const delta = [...added, ...removed];
  if (delta.length === 0) return false;
  return delta.every((l) => l.startsWith(LEGACY_NEXT_PREFIX));
}

/** True when kit:: or status:: labels were added/removed (not next:: alone). */
export function hasKitOrStatusLabelChange(event: unknown): boolean {
  const { added, removed } = labelDelta(event);
  return [...added, ...removed].some(
    (l) => l.startsWith("kit::") || l.startsWith("status::"),
  );
}

function labelsFrom(source: unknown): string[] {
  if (!source || typeof source !== "object") return [];
  const obj = source as Record<string, unknown>;
  const fromAttr = labelTitles(obj.labels);
  if (fromAttr.length > 0) return fromAttr;
  return [];
}

/**
 * Map a GitLab webhook payload to pipeline trigger variables for **issue sync**
 * only (`kit:sync-webhook`). Agent MR events enqueue jobs instead.
 */
export function mapWebhookToTriggerVars(event: unknown): TriggerVars | null {
  if (!event || typeof event !== "object") return null;
  const body = event as Record<string, unknown>;
  const objectKind = body.object_kind;
  const user = body.user as { username?: string } | undefined;

  if (objectKind === "issue") {
    const attrs = body.object_attributes as Record<string, unknown> | undefined;
    if (!attrs) return null;
    return {
      KIT_EVENT: "issue",
      KIT_ACTION: String(attrs.action ?? ""),
      KIT_IID: String(attrs.iid ?? ""),
      KIT_MESSAGE: `Sync issue #${attrs.iid} (${attrs.action})`,
    };
  }

  if (objectKind === "note") {
    if (isBotUsername(user?.username)) return null;
    const attrs = body.object_attributes as Record<string, unknown> | undefined;
    const issue = body.issue as Record<string, unknown> | undefined;
    if (!attrs) return null;
    if (attrs.system === true) return null;
    // MR notes enqueue agent jobs; only issue notes still trigger sync.
    if (body.merge_request) return null;
    if (!issue) return null;
    const noteBody = String(attrs.note ?? attrs.description ?? "").slice(
      0,
      4000,
    );
    return {
      KIT_EVENT: "note",
      KIT_ACTION: "note",
      KIT_IID: String(issue.iid ?? ""),
      KIT_NOTE_BODY: noteBody,
      KIT_MESSAGE: `Issue note on #${issue.iid}`,
    };
  }

  return null;
}

/** Create a branch/tag pipeline (source=api). Custom variables work here. */
export async function createProjectPipeline(opts: {
  gitlabUrl: string;
  projectId: string;
  token: string;
  ref: string;
  variables: TriggerVars;
}): Promise<Response> {
  const url =
    `${opts.gitlabUrl}/api/v4/projects/${
      encodeURIComponent(opts.projectId)
    }/pipeline`;
  const variables = Object.entries(opts.variables).map(([key, value]) => ({
    key,
    value,
  }));
  return fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "PRIVATE-TOKEN": opts.token,
    },
    body: JSON.stringify({
      ref: opts.ref,
      variables,
    }),
  });
}

/** @deprecated Prefer createProjectPipeline with a group access token. */
export async function triggerPipeline(opts: {
  gitlabUrl: string;
  projectId: string;
  token: string;
  ref: string;
  variables: TriggerVars;
}): Promise<Response> {
  const url =
    `${opts.gitlabUrl}/api/v4/projects/${
      encodeURIComponent(opts.projectId)
    }/trigger/pipeline`;
  return fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      token: opts.token,
      ref: opts.ref,
      variables: opts.variables,
    }),
  });
}

/**
 * Latest non-system MR note author before the current note (for previous-agent).
 */
export async function fetchPreviousNoteAuthor(
  opts: {
    gitlabUrl: string;
    projectId: string;
    token: string;
    mrIid: number;
    currentNoteId?: number;
  },
): Promise<string | null> {
  if (!opts.token) return null;
  const url =
    `${opts.gitlabUrl}/api/v4/projects/${
      encodeURIComponent(opts.projectId)
    }/merge_requests/${opts.mrIid}/notes?sort=desc&per_page=50`;
  const res = await fetch(url, {
    headers: { "PRIVATE-TOKEN": opts.token, Accept: "application/json" },
  });
  if (!res.ok) {
    console.error(
      `relay: list notes !${opts.mrIid} failed ${res.status} ${await res
        .text()}`,
    );
    return null;
  }
  const notes = await res.json() as Array<{
    id?: number;
    system?: boolean;
    author?: { username?: string };
  }>;
  for (const note of notes) {
    if (opts.currentNoteId != null && note.id === opts.currentNoteId) continue;
    if (note.system === true) continue;
    const username = note.author?.username;
    if (username) return username;
  }
  return null;
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

export function projectFromWebhook(event: unknown): {
  id: string;
  defaultBranch: string;
} | null {
  if (!event || typeof event !== "object") return null;
  const project = (event as Record<string, unknown>).project as
    | { id?: number | string; default_branch?: string }
    | undefined;
  if (!project?.id) return null;
  return {
    id: String(project.id),
    defaultBranch: project.default_branch || "main",
  };
}

let sharedPool: Pool | null = null;

function queueDbFromEnv(env: NodeJS.ProcessEnv): QueueDb | null {
  const connectionString = env.FLUE_DATABASE_URL || env.DATABASE_URL;
  if (!connectionString) return null;
  if (!sharedPool) {
    sharedPool = new Pool({
      connectionString,
      max: 2,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 30_000,
    });
  }
  return sharedPool;
}

function resolveEnqueue(
  env: NodeJS.ProcessEnv,
  deps: RelayDeps,
): EnqueueFn | null {
  if (deps.enqueueJob) return deps.enqueueJob;
  const db = queueDbFromEnv(env);
  if (!db) return null;
  return (job) => queueEnqueueJob(db, job);
}

async function enqueueWipe(
  enqueue: EnqueueFn,
  opts: {
    projectId: string;
    mrIid: number;
    mrId: number;
    reason: string;
  },
): Promise<void> {
  await enqueue({
    projectId: opts.projectId,
    mrIid: opts.mrIid,
    mrId: opts.mrId,
    role: "wipe",
    mode: "wipe",
    message: "",
    reason: opts.reason,
  });
}

export function createRelayHandler(
  env: NodeJS.ProcessEnv = process.env,
  deps: RelayDeps = {},
) {
  const markColdStart = deps.markColdStartHint ?? defaultMarkColdStartHint;
  const fetchPrevNote = deps.fetchPreviousNoteAuthor ??
    fetchPreviousNoteAuthor;
  const runProjectPipeline = deps.createProjectPipeline ??
    createProjectPipeline;

  return async (req: IncomingMessage, res: ServerResponse) => {
    if (req.method === "GET" && (req.url === "/health" || req.url === "/")) {
      res.writeHead(200, { "Content-Type": "text/plain" }).end("ok");
      return;
    }
    if (req.method !== "POST" || req.url !== "/hooks/gitlab") {
      res.writeHead(404).end("not found");
      return;
    }
    try {
      const raw = await readBody(req);
      const event = JSON.parse(raw) as Record<string, unknown>;
      const kind = String(event.object_kind ?? "?");
      const gitlabUrl = env.GITLAB_URL ||
        `https://${env.GITLAB_HOST || "gitlab.techtailors.net"}`;
      const fromHook = projectFromWebhook(event);
      const projectId = fromHook?.id || env.GITLAB_PROJECT_ID || "";
      const ref = fromHook?.defaultBranch || env.KIT_TRIGGER_REF || "main";
      const apiToken = env.GITLAB_TOKEN || env.GITLAB_GROUP_ACCESS_TOKEN || "";
      const triggerToken = env.PIPELINE_TRIGGER_TOKEN || "";

      if (!projectId) {
        console.error(`relay: project id missing object_kind=${kind}`);
        res.writeHead(500).end("project id missing from webhook");
        return;
      }

      // --- Issue sync: still create a project pipeline ---
      const syncVars = mapWebhookToTriggerVars(event);
      if (syncVars) {
        console.log(
          `relay: create sync pipeline project=${projectId} event=${syncVars.KIT_EVENT} action=${syncVars.KIT_ACTION || ""}`,
        );
        let upstream: Response;
        if (apiToken) {
          upstream = await runProjectPipeline({
            gitlabUrl,
            projectId,
            token: apiToken,
            ref,
            variables: syncVars,
          });
        } else if (triggerToken) {
          upstream = await triggerPipeline({
            gitlabUrl,
            projectId,
            token: triggerToken,
            ref,
            variables: syncVars,
          });
        } else {
          console.error("relay: no GITLAB_TOKEN or PIPELINE_TRIGGER_TOKEN");
          res.writeHead(500).end(
            "GITLAB_TOKEN (preferred) or PIPELINE_TRIGGER_TOKEN required",
          );
          return;
        }
        const text = await upstream.text();
        if (!upstream.ok) {
          console.error(
            `relay: gitlab ${upstream.status} project=${projectId} ${text.slice(0, 500)}`,
          );
        } else {
          console.log(`relay: ok ${upstream.status} project=${projectId}`);
        }
        res.writeHead(upstream.status, { "Content-Type": "application/json" })
          .end(text);
        return;
      }

      // --- Agent / lifecycle: enqueue jobs (no next::, no MR pipelines) ---
      const enqueue = resolveEnqueue(env, deps);
      const handled = await handleAgentWebhook(event, {
        projectId,
        gitlabUrl,
        apiToken,
        enqueue,
        fetchPrevNote,
        markColdStart,
      });
      if (!handled) {
        console.log(`relay: ignore object_kind=${kind}`);
        res.writeHead(204).end();
        return;
      }
      if (handled.error) {
        console.error(`relay: ${handled.error}`);
        res.writeHead(500).end(handled.error);
        return;
      }
      console.log(
        `relay: enqueued ${handled.enqueued} job(s) project=${projectId} kind=${kind}`,
      );
      res.writeHead(204).end();
    } catch (error) {
      console.error("relay: handler error", error);
      res.writeHead(400).end(
        error instanceof Error ? error.message : String(error),
      );
    }
  };
}

type AgentHandleResult =
  | null
  | { enqueued: number; error?: undefined }
  | { enqueued: number; error: string };

async function handleAgentWebhook(
  event: Record<string, unknown>,
  ctx: {
    projectId: string;
    gitlabUrl: string;
    apiToken: string;
    enqueue: EnqueueFn | null;
    fetchPrevNote: FetchPreviousNoteAuthorFn;
    markColdStart: MarkColdStartHintFn;
  },
): Promise<AgentHandleResult> {
  const kind = event.object_kind;

  if (kind === "note") {
    const user = event.user as { username?: string } | undefined;
    if (isBotUsername(user?.username)) return null;
    const attrs = event.object_attributes as Record<string, unknown> | undefined;
    const mr = event.merge_request as Record<string, unknown> | undefined;
    if (!attrs || !mr) return null;
    if (attrs.system === true) return null;

    if (!ctx.enqueue) {
      return { enqueued: 0, error: "enqueue unavailable (set FLUE_DATABASE_URL)" };
    }

    const mrIid = Number(mr.iid);
    const mrId = Number(mr.id ?? 0);
    const noteBody = String(attrs.note ?? attrs.description ?? "").slice(
      0,
      4000,
    );
    const labels = labelsFrom(mr);
    const currentNoteId = typeof attrs.id === "number"
      ? attrs.id
      : Number(attrs.id) || undefined;
    let previousNoteAuthor: string | null = null;
    if (ctx.apiToken) {
      previousNoteAuthor = await ctx.fetchPrevNote({
        gitlabUrl: ctx.gitlabUrl,
        projectId: ctx.projectId,
        token: ctx.apiToken,
        mrIid,
        currentNoteId,
      });
    }
    const roles = resolveDispatchRoles({
      labels,
      noteBody,
      previousNoteAuthor,
    });
    let n = 0;
    for (const role of roles) {
      await ctx.enqueue({
        projectId: ctx.projectId,
        mrIid,
        mrId,
        role,
        mode: "agent",
        message: noteBody,
        reason: "human_note",
      });
      n += 1;
    }
    return { enqueued: n };
  }

  if (kind === "merge_request") {
    const attrs = event.object_attributes as Record<string, unknown> | undefined;
    if (!attrs) return null;
    const action = String(attrs.action ?? "");
    const mrIid = Number(attrs.iid);
    const mrId = Number(attrs.id ?? 0);
    const labels = labelsFrom(attrs).length > 0
      ? labelsFrom(attrs)
      : labelTitles(event.labels);

    if (action === "reopen") {
      await ctx.markColdStart(ctx.projectId, mrIid);
      console.log(
        `relay: cold-start hint project=${ctx.projectId} mr=!${mrIid}`,
      );
      return { enqueued: 0 };
    }

    if (action === "close") {
      if (!ctx.enqueue) {
        return {
          enqueued: 0,
          error: "enqueue unavailable (set FLUE_DATABASE_URL)",
        };
      }
      await enqueueWipe(ctx.enqueue, {
        projectId: ctx.projectId,
        mrIid,
        mrId,
        reason: "mr_closed",
      });
      return { enqueued: 1 };
    }

    if (action === "merge") {
      if (!ctx.enqueue) {
        return {
          enqueued: 0,
          error: "enqueue unavailable (set FLUE_DATABASE_URL)",
        };
      }
      let n = 0;
      const title = String(attrs.title ?? "");
      const defaultBranch = String(
        (event.project as { default_branch?: string } | undefined)
          ?.default_branch ||
          process.env.KIT_TRIGGER_REF ||
          "main",
      );
      if (labels.includes("kit::spec")) {
        await ctx.enqueue({
          projectId: ctx.projectId,
          mrIid,
          mrId,
          role: "scaffolder",
          mode: "split",
          message: buildSplitModeMessage({
            mode: "split",
            mrIid,
            title,
            defaultBranch,
          }),
          reason: "mr_merged_spec",
        });
        n += 1;
      } else if (labels.includes("kit::epic")) {
        await ctx.enqueue({
          projectId: ctx.projectId,
          mrIid,
          mrId,
          role: "scaffolder",
          mode: "epic-split",
          message: buildSplitModeMessage({
            mode: "epic-split",
            mrIid,
            title,
            defaultBranch,
          }),
          reason: "mr_merged_epic",
        });
        n += 1;
      }
      await enqueueWipe(ctx.enqueue, {
        projectId: ctx.projectId,
        mrIid,
        mrId,
        reason: "mr_merged",
      });
      return { enqueued: n + 1 };
    }

    if (action === "update") {
      if (isOnlyNextLabelChange(event)) return null;
      if (!hasKitOrStatusLabelChange(event)) return null;
      if (!ctx.enqueue) {
        return {
          enqueued: 0,
          error: "enqueue unavailable (set FLUE_DATABASE_URL)",
        };
      }
      const roles = resolveDispatchRoles({ labels });
      let n = 0;
      for (const role of roles) {
        await ctx.enqueue({
          projectId: ctx.projectId,
          mrIid,
          mrId,
          role,
          mode: "agent",
          message: `MR !${mrIid} kit/status labels updated`,
          reason: "label_update",
        });
        n += 1;
      }
      return { enqueued: n };
    }

    return null;
  }

  return null;
}

if (
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const port = Number(process.env.PORT || 8787);
  createServer(createRelayHandler()).listen(port, () => {
    console.log(`slopkit webhook relay on :${port}`);
  });
}
