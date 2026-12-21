/**
 * Live collectors for the console: everything the browser can see, read with
 * the signed-in user's token.
 */
import { createGitLabClient } from "../../src/gitlab/client.ts";
import { gitLabForge } from "../../src/forge/gitlab.ts";
import { gitlabApiUrl } from "../../src/gitlab/env.ts";
import { gitlabFetch } from "../../src/gitlab/http.ts";
import { RuntimeClient } from "@slopkit/runtime-client";
import { collectPushItemsFromRepo } from "../../src/sync/collect-remote.ts";
import type { CollectDeps, ProjectRef, RuntimeSessionRef } from "./collect.ts";
import type { SpecDeps, SpecPlanFile } from "./specs.ts";
import { buildTask, type TaskView } from "./task.ts";
import type { TreeMr } from "./tree.ts";
import { parseMrStatus } from "../../src/gitlab/labels.ts";
import {
  agencySessionPrefix,
  isLiveStatus,
  parseAgencySessionName,
} from "../../src/runtime/session.ts";
import {
  sessionControlClientFromEnv,
  type SessionControlClient,
} from "../../src/runtime/session-control.ts";
import type { ChangeDiff, Forge } from "../../src/forge/types.ts";
import { gitHubForge } from "../../src/forge/github.ts";
import { GITHUB_API_URL, githubPages } from "../../src/github/http.ts";
import { planStatusAction, type TaskAction } from "./actions.ts";

export type LiveDepsOptions = {
  env: NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
  runtime?: { list(): Promise<RuntimeSessionRef[]> };
};

/**
 * The forge acting as the signed-in person: a person's OAuth token is a
 * bearer, not a PAT, so every console read is scoped to what that person can
 * see. `KIT_CONSOLE_FORGE=github` makes it GitHub, where a project id is the
 * repository's numeric id.
 */
function liveGitLab(options: LiveDepsOptions) {
  const fetchFn = options.fetchFn ?? fetch;
  if ((options.env.KIT_CONSOLE_FORGE || "").trim().toLowerCase() === "github") {
    const apiUrl = (options.env.GITHUB_API_URL || GITHUB_API_URL).trim().replace(/\/$/, "");
    return {
      kind: "github" as const,
      apiUrl,
      fetchFn,
      forgeFor: (token: string, projectId: number): Forge =>
        gitHubForge({ apiUrl, repo: String(projectId), token, fetchFn }),
    };
  }
  const apiUrl = gitlabApiUrl(options.env);
  return {
    kind: "gitlab" as const,
    apiUrl,
    fetchFn,
    forgeFor: (token: string, projectId: number): Forge =>
      gitLabForge(createGitLabClient({
        apiUrl,
        projectId: String(projectId),
        token,
        authScheme: "bearer",
        fetchFn,
      })),
  };
}

/** The repositories the signed-in person can read on GitHub, newest push first. */
async function gitHubProjects(
  apiUrl: string,
  token: string,
  fetchFn: typeof fetch,
): Promise<ProjectRef[]> {
  const repos = await githubPages<{ id: number; full_name: string; name: string }>(
    { apiUrl, token, fetchFn },
    "/user/repos?sort=pushed",
  );
  return repos.map((r) => ({ id: r.id, path: r.full_name, name: r.name }));
}

/**
 * The runtime's session list, or an empty list when no runtime client is
 * configured: the console still renders without one.
 */
function liveRuntime(
  options: LiveDepsOptions,
): { list(): Promise<RuntimeSessionRef[]> } {
  if (options.runtime) return options.runtime;
  try {
    const client = RuntimeClient.fromEnv(options.env);
    return {
      list: async () =>
        (await client.list()).map((s) => ({
          name: s.name,
          status: String(s.status),
        })),
    };
  } catch {
    return { list: () => Promise.resolve([]) };
  }
}

export function createLiveDeps(options: LiveDepsOptions): CollectDeps {
  const { kind, apiUrl, fetchFn, forgeFor } = liveGitLab(options);
  const runtime = liveRuntime(options);

  return {
    async projects(token) {
      if (kind === "github") return await gitHubProjects(apiUrl, token, fetchFn);
      const res = await gitlabFetch({
        apiUrl,
        token,
        authScheme: "bearer",
        fetchFn,
        path: `/projects?membership=true&min_access_level=10&simple=true` +
          `&per_page=100&order_by=last_activity_at`,
      });
      if (!res.ok) {
        throw new Error(`list projects failed: ${res.status}`);
      }
      const body = await res.json() as Array<{
        id: number;
        path_with_namespace?: string;
        name?: string;
      }>;
      return body.map((p): ProjectRef => ({
        id: p.id,
        path: p.path_with_namespace || p.name || String(p.id),
        name: p.name || String(p.id),
      }));
    },

    async mrs(projectId, token) {
      return await forgeFor(token, projectId).listOpenChanges();
    },

    async labelEvents(projectId, mrIid, token) {
      return await forgeFor(token, projectId).listLabelEvents(mrIid);
    },

    sessions: () => runtime.list(),
  };
}

/** Specs read from the default branch, plus every MR in any state. */
export function createLiveSpecDeps(options: LiveDepsOptions): SpecDeps {
  const { forgeFor } = liveGitLab(options);
  const runtime = liveRuntime(options);

  return {
    async plans(projectId, token): Promise<SpecPlanFile[]> {
      const forge = forgeFor(token, projectId);
      const ref = (await forge.getDefaultBranch()) || "main";
      const { items } = await collectPushItemsFromRepo({
        ref,
        listTree: (path, at) => forge.listTree(path, at),
        getFile: (filePath, at) => forge.getFile(filePath, at),
      });
      return items.map((item) => ({
        path: item.path,
        frontmatter: item.frontmatter,
      }));
    },

    async mrs(projectId, token): Promise<TreeMr[]> {
      const list = await forgeFor(token, projectId).listChanges();
      return list.map((mr) => ({
        iid: mr.number,
        title: mr.title,
        state: mr.state,
        status: parseMrStatus(mr.labels) ?? "",
        webUrl: mr.url,
      }));
    },

    sessions: () => runtime.list(),
  };
}

export type TaskActionResult =
  | { ok: true; message: string }
  | { ok: false; status: number; error: string };

export type TaskDeps = {
  task(options: {
    projectId: number;
    iid: number;
    token: string;
    sessions: RuntimeSessionRef[];
  }): Promise<TaskView>;
  comment(options: {
    projectId: number;
    iid: number;
    token: string;
    body: string;
  }): Promise<{ id: number }>;
  /** A status action, a merge or a stop, as the signed-in person. */
  act(options: {
    projectId: number;
    iid: number;
    token: string;
    action: TaskAction;
    note?: string;
  }): Promise<TaskActionResult>;
  diff(options: {
    projectId: number;
    iid: number;
    token: string;
  }): Promise<ChangeDiff[]>;
};

/** One MR with its conversation, for the task screen. */
export function createLiveTaskDeps(
  options: LiveDepsOptions & { control?: SessionControlClient | null },
): TaskDeps {
  const { forgeFor } = liveGitLab(options);
  const control = options.control !== undefined
    ? options.control
    : sessionControlClientFromEnv(options.env);

  return {
    async task({ projectId, iid, token, sessions }) {
      const forge = forgeFor(token, projectId);
      const [mr, notes, labelEvents] = await Promise.all([
        forge.getChange(iid),
        forge.listChangeNotes(iid),
        forge.listLabelEvents(iid).catch(() => []),
      ]);
      const session = sessions.find((candidate) =>
        candidate.name?.startsWith(
          agencySessionPrefix(String(projectId), iid),
        )
      );
      return buildTask({
        projectId,
        mr: {
          iid: mr.number,
          title: mr.title,
          state: mr.state,
          status: parseMrStatus(mr.labels) ?? "",
          webUrl: mr.url,
          sourceBranch: mr.sourceBranch,
          targetBranch: mr.targetBranch,
          draft: mr.draft,
          labels: mr.labels,
        },
        notes,
        labelEvents,
        session: session?.name
          ? {
            name: session.name,
            role: parseAgencySessionName(session.name)?.role ?? "agent",
            status: session.status,
          }
          : null,
      });
    },

    async comment({ projectId, iid, token, body }) {
      return await forgeFor(token, projectId).addChangeNote(iid, body);
    },

    async act({ projectId, iid, token, action, note }) {
      const forge = forgeFor(token, projectId);
      // The forge decides what a token may write; this check only keeps a
      // reader from reaching the relay's own runtime credential through stop.
      if (!(await forge.canWrite())) {
        return { ok: false, status: 403, error: "you need write access to this project" };
      }
      const change = await forge.getChange(iid);
      if (change.state !== "open") {
        return { ok: false, status: 409, error: `the change is ${change.state}` };
      }
      if (action === "merge") {
        const after = await forge.mergeChange(iid, {
          ...(change.headSha ? { sha: change.headSha } : {}),
          whenChecksPass: true,
        });
        return {
          ok: true,
          message: after.state === "merged"
            ? "merged"
            : "set to merge when the pipeline succeeds",
        };
      }
      if (action === "stop") {
        if (!control) {
          return { ok: false, status: 503, error: "the relay has no runtime to stop sessions on" };
        }
        const prefix = agencySessionPrefix(String(projectId), iid);
        const live = (await control.list()).filter((s) =>
          s.name?.startsWith(prefix) && isLiveStatus(String(s.status))
        );
        for (const session of live) await control.delete(session.id);
        return {
          ok: true,
          message: live.length
            ? `stopped ${live.map((s) => s.name).join(", ")}`
            : "no running session",
        };
      }
      const plan = planStatusAction(action, change.labels);
      if (!plan.ok) return { ok: false, status: 409, error: plan.error };
      const text = note?.trim();
      if (action === "request-changes") {
        if (!text) {
          return { ok: false, status: 400, error: "say what to change" };
        }
        await forge.addChangeNote(iid, text);
      }
      await forge.updateChange(iid, { labels: plan.labels });
      return { ok: true, message: `${plan.from} → ${plan.to}` };
    },

    async diff({ projectId, iid, token }) {
      return await forgeFor(token, projectId).listChangeDiffs(iid);
    },
  };
}
