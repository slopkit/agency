#!/usr/bin/env node
/**
 * Cancel active CI on integration-test projects (name prefix test-), then archive them.
 *
 *   GITLAB_TOKEN=… node --experimental-strip-types scripts/stop-and-archive-test-projects.ts [--dry-run]
 */
const HOST = process.env.GITLAB_HOST || "gitlab.techtailors.net";
const API = `https://${HOST}/api/v4`;
const TOKEN = process.env.GITLAB_TOKEN ||
  process.env.GITLAB_GROUP_ACCESS_TOKEN || "";
const GROUP = process.env.CLEANUP_GROUP || "dev-agency";
const dryRun = process.argv.includes("--dry-run");

const ACTIVE_PIPELINE_STATUSES = [
  "created",
  "waiting_for_resource",
  "preparing",
  "pending",
  "running",
  "scheduled",
] as const;

type Project = {
  id: number;
  name: string;
  path_with_namespace: string;
  archived: boolean;
};

type Pipeline = {
  id: number;
  status: string;
  ref: string;
};

async function api(
  path: string,
  init?: RequestInit,
): Promise<{ ok: boolean; status: number; body: unknown }> {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      "PRIVATE-TOKEN": TOKEN,
      ...(init?.headers || {}),
    },
  });
  const text = await res.text();
  let body: unknown = text;
  try {
    body = text ? JSON.parse(text) : null;
  } catch {
    /* keep text */
  }
  return { ok: res.ok, status: res.status, body };
}

async function listGroupProjects(groupId: number): Promise<Project[]> {
  const projects: Project[] = [];
  for (let page = 1; ; page++) {
    const { ok, body } = await api(
      `/groups/${groupId}/projects?per_page=100&page=${page}&include_subgroups=true&archived=false`,
    );
    if (!ok || !Array.isArray(body) || body.length === 0) break;
    projects.push(...(body as Project[]));
  }
  return projects;
}

async function listActivePipelines(projectId: number): Promise<Pipeline[]> {
  const pipelines: Pipeline[] = [];
  for (const status of ACTIVE_PIPELINE_STATUSES) {
    for (let page = 1; ; page++) {
      const { ok, body } = await api(
        `/projects/${projectId}/pipelines?status=${status}&per_page=100&page=${page}`,
      );
      if (!ok || !Array.isArray(body) || body.length === 0) break;
      pipelines.push(...(body as Pipeline[]));
    }
  }
  return pipelines;
}

async function main() {
  if (!TOKEN) {
    console.error("ERROR: GITLAB_TOKEN or GITLAB_GROUP_ACCESS_TOKEN not set");
    process.exit(1);
  }

  console.log(`Stop CI + archive test-* projects in ${GROUP} (dry-run=${dryRun})`);

  const groupRes = await api(`/groups/${encodeURIComponent(GROUP)}`);
  if (!groupRes.ok) {
    console.error(`Failed to get group: ${groupRes.status}`, groupRes.body);
    process.exit(1);
  }
  const group = groupRes.body as { id: number };

  const projects = (await listGroupProjects(group.id)).filter((p) =>
    p.name.startsWith("test-")
  );
  console.log(`Found ${projects.length} active test-* project(s)`);

  let canceled = 0;
  let archived = 0;

  for (const p of projects) {
    console.log(`\n${p.path_with_namespace} (#${p.id})`);
    const pipelines = await listActivePipelines(p.id);
    if (pipelines.length === 0) {
      console.log("  no active pipelines");
    }
    for (const pipe of pipelines) {
      console.log(`  cancel pipeline #${pipe.id} (${pipe.status} @ ${pipe.ref})`);
      if (dryRun) continue;
      const res = await api(`/projects/${p.id}/pipelines/${pipe.id}/cancel`, {
        method: "POST",
      });
      console.log(`    → ${res.status}`);
      if (res.ok) canceled += 1;
    }

    console.log("  archive");
    if (!dryRun) {
      const res = await api(`/projects/${p.id}/archive`, { method: "POST" });
      console.log(`    → ${res.status}`);
      if (res.ok) archived += 1;
    }
  }

  console.log(
    `\nDone. canceled_pipelines=${canceled} archived=${archived} dry-run=${dryRun}`,
  );
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
