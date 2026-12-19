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
import { parseAgencySessionName, agencySessionPrefix } from "../../src/runtime/session.ts";

export type LiveDepsOptions = {
  env: NodeJS.ProcessEnv;
  fetchFn?: typeof fetch;
  runtime?: { list(): Promise<RuntimeSessionRef[]> };
};

/**
 * A GitLab client acting as the signed-in person: a person's OAuth token is a
 * bearer, not a PAT, so every console read is scoped to what that person can
 * see.
 */
function liveGitLab(options: LiveDepsOptions) {
  const fetchFn = options.fetchFn ?? fetch;
  const apiUrl = gitlabApiUrl(options.env);
  return {
    apiUrl,
    fetchFn,
    forgeFor: (token: string, projectId: number) =>
      gitLabForge(createGitLabClient({
        apiUrl,
        projectId: String(projectId),
        token,
        authScheme: "bearer",
        fetchFn,
      })),
  };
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
  const { apiUrl, fetchFn, forgeFor } = liveGitLab(options);
  const runtime = liveRuntime(options);

  return {
    async projects(token) {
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
};

/** One MR with its conversation, for the task screen. */
export function createLiveTaskDeps(options: LiveDepsOptions): TaskDeps {
  const { forgeFor } = liveGitLab(options);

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
  };
}
