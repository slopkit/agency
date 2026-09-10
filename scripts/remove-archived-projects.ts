#!/usr/bin/env node
/**
 * Permanently delete archived projects in CLEANUP_GROUP older than N days.
 *
 *   GITLAB_TOKEN=… node --experimental-strip-types scripts/remove-archived-projects.ts [--older-than-days 3] [--dry-run]
 *
 * Age uses last_activity_at, then created_at (GitLab simple listings have no archived_at).
 */
const HOST = process.env.GITLAB_HOST || "gitlab.techtailors.net";
const API = `https://${HOST}/api/v4`;
const TOKEN = process.env.GITLAB_TOKEN ||
  process.env.GITLAB_GROUP_ACCESS_TOKEN || "";
const GROUP = process.env.CLEANUP_GROUP || "slopkit/dev-agency";

const olderArg = process.argv.find((a) => a.startsWith("--older-than-days"));
const olderThanDays = Number(
  olderArg?.split("=")[1] ||
    process.argv[process.argv.indexOf("--older-than-days") + 1] ||
    3,
);
const dryRun = process.argv.includes("--dry-run");

type Project = {
  id: number;
  name: string;
  path_with_namespace: string;
  archived?: boolean;
  created_at: string;
  last_activity_at?: string;
};

function projectAgeAt(p: Project): Date {
  return new Date(p.last_activity_at || p.created_at);
}

async function main() {
  if (!TOKEN) {
    console.error("ERROR: GITLAB_TOKEN or GITLAB_GROUP_ACCESS_TOKEN not set");
    process.exit(1);
  }
  if (!Number.isFinite(olderThanDays) || olderThanDays < 0) {
    console.error("ERROR: --older-than-days must be a number >= 0");
    process.exit(1);
  }

  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - olderThanDays);
  console.log(
    `Removing archived projects older than ${olderThanDays}d in ${GROUP}`,
  );
  console.log(`Cutoff: ${cutoff.toISOString()} dry-run=${dryRun}`);

  const groupRes = await fetch(`${API}/groups/${encodeURIComponent(GROUP)}`, {
    headers: { "PRIVATE-TOKEN": TOKEN },
  });
  if (!groupRes.ok) {
    console.error(
      `Failed to get group: ${groupRes.status} ${await groupRes.text()}`,
    );
    process.exit(1);
  }
  const group = await groupRes.json() as { id: number };

  const projects: Project[] = [];
  for (let page = 1; ; page++) {
    const res = await fetch(
      `${API}/groups/${group.id}/projects?per_page=100&page=${page}` +
        `&include_subgroups=true&archived=true`,
      { headers: { "PRIVATE-TOKEN": TOKEN } },
    );
    if (!res.ok) {
      console.error(
        `Failed to list archived projects: ${res.status} ${await res.text()}`,
      );
      process.exit(1);
    }
    const batch = await res.json() as Project[];
    if (!batch.length) break;
    projects.push(...batch);
    if (batch.length < 100) break;
  }

  const targets = projects.filter((p) =>
    projectAgeAt(p) < cutoff &&
    !p.path_with_namespace.includes("-deletion_scheduled-")
  );
  console.log(`Found ${targets.length} / ${projects.length} archived to delete`);

  let deleted = 0;
  for (const p of targets) {
    console.log(`- ${p.path_with_namespace} (${projectAgeAt(p).toISOString()})`);
    if (dryRun) continue;
    const res = await fetch(`${API}/projects/${p.id}`, {
      method: "DELETE",
      headers: { "PRIVATE-TOKEN": TOKEN },
    });
    const body = await res.text();
    console.log(`  → ${res.status}${body ? ` ${body}` : ""}`);
    if (res.ok || res.status === 202) deleted += 1;
  }

  console.log(`Done. deleted=${deleted} dry-run=${dryRun}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
