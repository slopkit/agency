/**
 * Live collectors for the console: everything the browser can see, read with
 * the signed-in user's token.
 */
import { createGitLabClient } from "../../src/gitlab/client.ts";
import { gitlabApiUrl } from "../../src/gitlab/env.ts";
import { RuntimeClient } from "@slopkit/runtime-client";
import type { CollectDeps, ProjectRef, RuntimeSessionRef } from "./collect.ts";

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
