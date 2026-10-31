/**
 * Live collectors for the console: everything the browser can see, read with
 * the signed-in user's token.
 */
import { createGitLabClient } from "../../src/gitlab/client.ts";
import { gitlabApiUrl } from "../../src/gitlab/env.ts";
import { RuntimeClient } from "@slopkit/runtime-client";
import { collectPushItemsFromRepo } from "../../src/sync/collect-remote.ts";
import type { CollectDeps, ProjectRef, RuntimeSessionRef } from "./collect.ts";
import type { SpecDeps, SpecPlanFile } from "./specs.ts";
import { buildTask, type TaskView } from "./task.ts";
import type { TreeMr } from "./tree.ts";
import { parseMrStatus } from "../../src/gitlab/labels.ts";

export type LiveDepsOptions = {
  env: NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
  runtime?: { list(): Promise<RuntimeSessionRef[]> };
};

export function createLiveDeps(options: LiveDepsOptions): CollectDeps {
  const { env } = options;
  const fetchFn = options.fetchFn ?? fetch;
  const apiUrl = gitlabApiUrl(env);
  const runtime = options.runtime ??
    (() => {
      try {
        const client = RuntimeClient.fromEnv(env);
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
    })();

  const clientFor = (token: string, projectId: number) =>
    createGitLabClient({
      apiUrl,
      projectId: String(projectId),
      token,
      // A person's OAuth token, not a PAT: GitLab only accepts it as a bearer.
      authScheme: "bearer",
      fetchFn,
    });

  return {
    async projects(token) {
      const res = await fetchFn(
        `${apiUrl}/projects?membership=true&min_access_level=10&simple=true` +
          `&per_page=100&order_by=last_activity_at`,
        { headers: { authorization: `Bearer ${token}` } },
      );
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
      return await clientFor(token, projectId).listOpenMergeRequests();
    },

    async labelEvents(projectId, mrIid, token) {
      return await clientFor(token, projectId).fetchMrLabelEvents(mrIid);
    },

    sessions: () => runtime.list(),
  };
}

/** Small TTL cache keyed by session + project, dropped on logout. */
export function createTtlCache<T>(ttlMs: number) {
  const entries = new Map<string, { at: number; value: T }>();
  return {
    get(key: string, now = Date.now()): T | undefined {
      const hit = entries.get(key);
      if (!hit) return undefined;
      if (now - hit.at > ttlMs) {
        entries.delete(key);
        return undefined;
      }
      return hit.value;
    },
    set(key: string, value: T, now = Date.now()): void {
      entries.set(key, { at: now, value });
    },
    drop(prefix: string): void {
      for (const key of entries.keys()) {
        if (key.startsWith(prefix)) entries.delete(key);
      }
    },
    clear(): void {
      entries.clear();
    },
  };
}


/** Specs read from the default branch, plus every MR in any state. */
export function createLiveSpecDeps(options: LiveDepsOptions): SpecDeps {
  const { env } = options;
  const fetchFn = options.fetchFn ?? fetch;
  const apiUrl = gitlabApiUrl(env);
  const runtime = options.runtime ??
    (() => {
      try {
        const client = RuntimeClient.fromEnv(env);
        return {
          list: () =>
            client.list().then((sessions) =>
              sessions.map((s) => ({
                name: s.name,
                status: String(s.status),
              }))
            ),
        };
      } catch {
        return { list: () => Promise.resolve([]) };
      }
    })();

  const clientFor = (token: string, projectId: number) =>
    createGitLabClient({
      apiUrl,
      projectId: String(projectId),
      token,
      // A person's OAuth token, not a PAT: GitLab only accepts it as a bearer.
      authScheme: "bearer",
      fetchFn,
    });

  return {
    async plans(projectId, token): Promise<SpecPlanFile[]> {
      const client = clientFor(token, projectId);
      const project = await client.getProject();
      const ref = project.default_branch || "main";
      const { items } = await collectPushItemsFromRepo({
        ref,
        listTree: (path, at) => client.listTree(path, at),
        getFile: (filePath, at) => client.getFile(filePath, at),
      });
      return items.map((item) => ({
        path: item.path,
        frontmatter: item.frontmatter,
      }));
    },

    async mrs(projectId, token): Promise<TreeMr[]> {
      const list = await clientFor(token, projectId).listAllMergeRequests();
      return list.map((mr) => ({
        iid: mr.iid,
        title: mr.title,
        state: mr.state,
        status: parseMrStatus(mr.labels || []) ?? "",
        webUrl: mr.web_url,
      }));
    },

    sessions: () => runtime.list(),
  };
}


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
  approve(options: {
    projectId: number;
    iid: number;
    token: string;
  }): Promise<void>;
};

/** One MR with its conversation, for the task screen. */
export function createLiveTaskDeps(options: LiveDepsOptions): TaskDeps {
  const { env } = options;
  const fetchFn = options.fetchFn ?? fetch;
  const apiUrl = gitlabApiUrl(env);
  const clientFor = (token: string, projectId: number) =>
    createGitLabClient({
      apiUrl,
      projectId: String(projectId),
      token,
      authScheme: "bearer",
      fetchFn,
    });

  return {
    async task({ projectId, iid, token, sessions }) {
      const client = clientFor(token, projectId);
      const [mr, notes, labelEvents] = await Promise.all([
        client.getMergeRequest(iid),
        client.listMrNotes(iid),
        client.fetchMrLabelEvents(iid).catch(() => []),
      ]);
      const session = sessions.find((candidate) =>
        candidate.name?.startsWith(`agency-${projectId}-${iid}-`)
      );
      return buildTask({
        projectId,
        mr: {
          iid: mr.iid,
          title: mr.title,
          state: mr.state,
          status: parseMrStatus(mr.labels || []) ?? "",
          webUrl: mr.web_url,
          sourceBranch: mr.source_branch,
          targetBranch: mr.target_branch,
          draft: Boolean(mr.draft),
          labels: mr.labels || [],
        },
        notes,
        labelEvents,
        session: session?.name
          ? {
            name: session.name,
            role: session.name.match(/^agency-[^-]+-\d+-(?<role>[a-z]+)$/)
              ?.groups?.role ?? "agent",
            status: session.status,
          }
          : null,
      });
    },

    async comment({ projectId, iid, token, body }) {
      return await clientFor(token, projectId).createMrNote(iid, body);
    },

    async approve({ projectId, iid, token }) {
      await clientFor(token, projectId).approveMergeRequest(iid);
    },
  };
}
