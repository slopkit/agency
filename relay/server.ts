import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { roleFromLabels } from "../src/agents/identities.ts";
import {
  NEXT_PREFIX,
  nextLabelForRole,
  stripNextLabels,
  type AgentRole,
} from "../src/gitlab/labels.ts";

export type TriggerVars = Record<string, string>;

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

/**
 * True when an MR update's label delta is only next::* (set by relay or
 * cleared by agent-run). Those must not create another pipeline.
 */
export function isOnlyNextLabelChange(event: unknown): boolean {
  const { added, removed } = labelDelta(event);
  const delta = [...added, ...removed];
  if (delta.length === 0) return false;
  return delta.every((l) => l.startsWith(NEXT_PREFIX));
}

/** True when kit:: or status:: labels were added/removed (not next:: alone). */
export function hasKitOrStatusLabelChange(event: unknown): boolean {
  const { added, removed } = labelDelta(event);
  return [...added, ...removed].some(
    (l) => l.startsWith("kit::") || l.startsWith("status::"),
  );
}

/**
 * Map a GitLab webhook payload to pipeline trigger variables.
 * Returns null when the event should be ignored.
 * For note/MR events, KIT_AGENT_ROLE is filled later via enrichWithAgentRole.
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

  if (objectKind === "merge_request") {
    const attrs = body.object_attributes as Record<string, unknown> | undefined;
    if (!attrs) return null;
    const action = String(attrs.action ?? "");
    // GitLab already creates an MR pipeline on open/reopen. Creating another
    // from the relay doubles kit:agent:* jobs; they then skip each other.
    if (action === "open" || action === "reopen") return null;
    // update: only when kit::/status:: labels change.
    // Pipeline creation, next:: stamp/clear, description edits must not loop.
    if (action === "update") {
      if (isOnlyNextLabelChange(event)) return null;
      if (!hasKitOrStatusLabelChange(event)) return null;
    } else {
      return null;
    }
    const labels = Array.isArray(attrs.labels)
      ? (attrs.labels as Array<{ title?: string; name?: string }>).map((l) =>
        l.title || l.name || ""
      )
        .filter(Boolean)
      : [];
    // Also accept top-level labels array of strings if present
    const labelNames = labels.length > 0
      ? labels
      : Array.isArray(body.labels)
      ? (body.labels as Array<string | { title?: string; name?: string }>).map(
        (l) => typeof l === "string" ? l : l.title || l.name || ""
      ).filter(Boolean)
      : [];
    const role = roleFromLabels(labelNames);
    const vars: TriggerVars = {
      KIT_EVENT: "merge_request",
      KIT_ACTION: action,
      KIT_MR_IID: String(attrs.iid ?? ""),
      KIT_IID: String(attrs.iid ?? ""),
      KIT_MESSAGE: `Sync MR !${attrs.iid} (${action})`,
    };
    if (role) vars.KIT_AGENT_ROLE = role;
    return vars;
  }

  if (objectKind === "note") {
    // Agent mr_comment must not re-trigger itself.
    if (isBotUsername(user?.username)) return null;
    const attrs = body.object_attributes as Record<string, unknown> | undefined;
    const mr = body.merge_request as Record<string, unknown> | undefined;
    const issue = body.issue as Record<string, unknown> | undefined;
    if (!attrs) return null;
    if (attrs.system === true) return null;
    const noteBody = String(attrs.note ?? attrs.description ?? "").slice(
      0,
      4000,
    );
    if (mr) {
      return {
        KIT_EVENT: "note",
        KIT_ACTION: "note",
        KIT_MR_IID: String(mr.iid ?? ""),
        KIT_IID: String(mr.iid ?? ""),
        KIT_NOTE_BODY: noteBody,
        KIT_MESSAGE:
          `Human commented on MR !${mr.iid}. Respond and continue.`,
      };
    }
    if (issue) {
      return {
        KIT_EVENT: "note",
        KIT_ACTION: "note",
        KIT_IID: String(issue.iid ?? ""),
        KIT_NOTE_BODY: noteBody,
        KIT_MESSAGE: `Issue note on #${issue.iid}`,
      };
    }
  }

  return null;
}

/** Fetch MR labels and set KIT_AGENT_ROLE; return null to skip the pipeline. */
export async function enrichWithAgentRole(
  variables: TriggerVars,
  opts: {
    gitlabUrl: string;
    projectId: string;
    token: string;
  },
): Promise<TriggerVars | null> {
  if (variables.KIT_EVENT === "issue") return variables;
  if (variables.KIT_EVENT !== "note" && variables.KIT_EVENT !== "merge_request") {
    return variables;
  }
  if (variables.KIT_AGENT_ROLE) return variables;
  const mrIid = variables.KIT_MR_IID || variables.KIT_IID;
  if (!mrIid) return null;
  if (!opts.token) return null;

  const url =
    `${opts.gitlabUrl}/api/v4/projects/${
      encodeURIComponent(opts.projectId)
    }/merge_requests/${mrIid}`;
  const res = await fetch(url, {
    headers: { "PRIVATE-TOKEN": opts.token, Accept: "application/json" },
  });
  if (!res.ok) {
    console.error(
      `relay: get MR !${mrIid} failed ${res.status} ${await res.text()}`,
    );
    return null;
  }
  const mr = await res.json() as { labels?: string[] };
  const role = roleFromLabels(mr.labels ?? []);
  if (!role) {
    console.log(
      `relay: no agent role for !${mrIid} labels=[${
        (mr.labels ?? []).join(", ")
      }]`,
    );
    return null;
  }
  return { ...variables, KIT_AGENT_ROLE: role };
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

/**
 * Create a merge-request pipeline (source=merge_request_event).
 * Shows under the MR Pipelines tab. Custom variables are NOT applied on
 * GitLab CE 18 (confirmed empty); job selection must use MR labels / rules.
 */
export async function createMergeRequestPipeline(opts: {
  gitlabUrl: string;
  projectId: string;
  token: string;
  mrIid: string;
}): Promise<Response> {
  const url =
    `${opts.gitlabUrl}/api/v4/projects/${
      encodeURIComponent(opts.projectId)
    }/merge_requests/${encodeURIComponent(opts.mrIid)}/pipelines`;
  return fetch(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "PRIVATE-TOKEN": opts.token,
    },
    body: JSON.stringify({}),
  });
}

/** Set `next::<role>` on the MR (strip any prior next::). CI prefers this label. */
export async function setMrNextRole(opts: {
  gitlabUrl: string;
  projectId: string;
  token: string;
  mrIid: string;
  role: AgentRole;
}): Promise<boolean> {
  const url =
    `${opts.gitlabUrl}/api/v4/projects/${
      encodeURIComponent(opts.projectId)
    }/merge_requests/${encodeURIComponent(opts.mrIid)}`;
  const get = await fetch(url, {
    headers: { "PRIVATE-TOKEN": opts.token, Accept: "application/json" },
  });
  if (!get.ok) {
    console.error(
      `relay: get MR !${opts.mrIid} for next:: failed ${get.status} ${await get
        .text()}`,
    );
    return false;
  }
  const mr = await get.json() as { labels?: string[] };
  const labels = [
    ...stripNextLabels(mr.labels ?? []),
    nextLabelForRole(opts.role),
  ];
  const put = await fetch(url, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      "PRIVATE-TOKEN": opts.token,
    },
    body: JSON.stringify({ labels: labels.join(",") }),
  });
  if (!put.ok) {
    console.error(
      `relay: set next::${opts.role} on !${opts.mrIid} failed ${put.status} ${await put
        .text()}`,
    );
    return false;
  }
  console.log(`relay: set next::${opts.role} on !${opts.mrIid}`);
  return true;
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

export function createRelayHandler(env: NodeJS.ProcessEnv = process.env) {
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
      const event = JSON.parse(raw);
      const kind = (event as { object_kind?: string })?.object_kind ?? "?";
      let variables = mapWebhookToTriggerVars(event);
      if (!variables) {
        console.log(`relay: ignore object_kind=${kind}`);
        res.writeHead(204).end();
        return;
      }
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

      if (apiToken && variables.KIT_EVENT !== "issue") {
        variables = await enrichWithAgentRole(variables, {
          gitlabUrl,
          projectId,
          token: apiToken,
        });
        if (!variables) {
          res.writeHead(204).end();
          return;
        }
      } else if (
        variables.KIT_EVENT !== "issue" && !variables.KIT_AGENT_ROLE
      ) {
        // Trigger-token path without API: cannot resolve role from labels.
        console.log("relay: skip agent event — no API token to resolve role");
        res.writeHead(204).end();
        return;
      }

      const mrIid = variables.KIT_MR_IID ||
        (variables.KIT_EVENT === "merge_request" || variables.KIT_EVENT === "note"
          ? variables.KIT_IID
          : "");
      const useMrPipeline = !!apiToken && !!mrIid &&
        variables.KIT_EVENT !== "issue";

      const mode = useMrPipeline
        ? "mr"
        : apiToken
        ? "api"
        : triggerToken
        ? "trigger"
        : "none";
      console.log(
        `relay: create pipeline project=${projectId} mode=${mode} mr=${mrIid || "-"} event=${variables.KIT_EVENT} role=${variables.KIT_AGENT_ROLE || "-"} action=${variables.KIT_ACTION || ""}`,
      );

      let upstream: Response;
      if (useMrPipeline) {
        // Two-step: stamp next::<role>, then create MR pipeline (jobs prefer next::).
        const role = variables.KIT_AGENT_ROLE as AgentRole | undefined;
        if (role) {
          const ok = await setMrNextRole({
            gitlabUrl,
            projectId,
            token: apiToken,
            mrIid,
            role,
          });
          // Soft-fail: still create the MR pipeline so a bad stamp (token
          // scope / 404) does not drop the agent dispatch entirely.
          if (!ok) {
            console.error(
              `relay: next:: stamp failed for !${mrIid}; creating pipeline anyway`,
            );
          }
        }
        upstream = await createMergeRequestPipeline({
          gitlabUrl,
          projectId,
          token: apiToken,
          mrIid,
        });
      } else if (apiToken) {
        upstream = await createProjectPipeline({
          gitlabUrl,
          projectId,
          token: apiToken,
          ref,
          variables,
        });
      } else if (triggerToken) {
        upstream = await triggerPipeline({
          gitlabUrl,
          projectId,
          token: triggerToken,
          ref,
          variables,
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
    } catch (error) {
      console.error("relay: handler error", error);
      res.writeHead(400).end(
        error instanceof Error ? error.message : String(error),
      );
    }
  };
}

if (
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const port = Number(process.env.PORT || 8787);
  createServer(createRelayHandler()).listen(port, () => {
    console.log(`slopkit webhook relay on :${port}`);
  });
}
