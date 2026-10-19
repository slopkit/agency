#!/usr/bin/env node
/**
 * Archive old integration-test projects (name prefix test-).
 *
 *   GITLAB_CLEANUP_TOKEN=… node --experimental-strip-types scripts/cleanup-projects.ts [--older-than-days 3] [--dry-run]
 *
 * The token must be allowed to archive projects in CLEANUP_GROUP (an Owner
 * token). The job exits non-zero if any archive request fails.
 */
const HOST = process.env.GITLAB_HOST || "gitlab.techtailors.net";
const API = `https://${HOST}/api/v4`;
const TOKEN = process.env.GITLAB_CLEANUP_TOKEN ||
  process.env.GITLAB_TOKEN ||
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
  archived: boolean;
  created_at: string;
};

async function main() {
  if (!TOKEN) {
    console.error("ERROR: GITLAB_TOKEN or GITLAB_GROUP_ACCESS_TOKEN not set");
    process.exit(1);
  }

  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - olderThanDays);
  console.log(`Cleaning test projects older than ${olderThanDays}d in ${GROUP}`);
  console.log(`Cutoff: ${cutoff.toISOString()} dry-run=${dryRun}`);

  const groupRes = await fetch(`${API}/groups/${encodeURIComponent(GROUP)}`, {
    headers: { "PRIVATE-TOKEN": TOKEN },
  });
  if (!groupRes.ok) {
    console.error(`Failed to get group: ${groupRes.status} ${await groupRes.text()}`);
    process.exit(1);
  }
  const group = await groupRes.json() as { id: number };

  const projects: Project[] = [];
  for (let page = 1; ; page++) {
    const res = await fetch(
      `${API}/groups/${group.id}/projects?per_page=100&page=${page}` +
        `&include_subgroups=true&archived=false`,
      { headers: { "PRIVATE-TOKEN": TOKEN } },
    );
    if (!res.ok) {
      console.error(`Failed to list projects: ${res.status} ${await res.text()}`);
      process.exit(1);
    }
    const batch = await res.json() as Project[];
    if (!batch.length) break;
    projects.push(...batch);
  }

  const targets = projects.filter((p) =>
    !p.archived && p.name.startsWith("test-") && new Date(p.created_at) < cutoff
  );
  console.log(`Found ${targets.length} / ${projects.length} to archive`);

  for (const p of targets) {
    console.log(`- ${p.path_with_namespace} (${p.created_at})`);
    if (dryRun) continue;
    const res = await fetch(`${API}/projects/${p.id}/archive`, {
      method: "POST",
      headers: { "PRIVATE-TOKEN": TOKEN },
    });
    if (!res.ok) {
      console.error(`  → ${res.status} ${await res.text()}`);
      process.exitCode = 1;
    } else {
      console.log(`  → ${res.status}`);
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
