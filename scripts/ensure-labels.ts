#!/usr/bin/env node
/**
 * Create or update the agency labels on the current CI project from
 * `LABEL_CATALOG` (idempotent). GitLab label names are unique, so POST first
 * and PUT on conflict to refresh color/description as the catalog changes.
 *
 * Env: GITLAB_TOKEN | GITLAB_GROUP_ACCESS_TOKEN, CI_PROJECT_ID, CI_API_V4_URL,
 *      GITLAB_HOST
 * Flags: --dry-run
 *
 * Runs as a CI job, so the endpoint is the pipeline's: `gitlabApiUrl` in
 * pipeline mode, where `CI_API_V4_URL` outranks `GITLAB_HOST`.
 */
import { gitlabApiUrl } from "../src/gitlab/env.ts";
import { LABEL_CATALOG, type LabelDefinition } from "../src/gitlab/labels.ts";

type FetchImpl = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

const dryRun = process.argv.includes("--dry-run");

export function labelPayload(
  label: LabelDefinition,
): { name: string; color: string; description: string } {
  return {
    name: label.name,
    color: label.color,
    description: label.description,
  };
}

function headers(token: string): Record<string, string> {
  return {
    "PRIVATE-TOKEN": token,
    Accept: "application/json",
    "Content-Type": "application/json",
  };
}

/**
 * Write one label. The endpoint, token, and project are read here rather than
 * at import, so a test can point this at a different environment and the
 * helper follows — and so the job's endpoint is the one it writes to.
 */
export async function upsertLabel(
  label: LabelDefinition,
  opts: {
    env?: NodeJS.ProcessEnv;
    fetchImpl?: FetchImpl;
    dryRun?: boolean;
  } = {},
): Promise<void> {
  const env = opts.env ?? process.env;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const isDryRun = opts.dryRun ?? dryRun;
  const api = gitlabApiUrl(env, "pipeline");
  const token = env.GITLAB_TOKEN || env.GITLAB_GROUP_ACCESS_TOKEN || "";
  const project = env.CI_PROJECT_ID || "";
  const path = `${api}/projects/${encodeURIComponent(project)}/labels`;
  if (isDryRun) {
    console.log(`would upsert ${label.name} ${label.color}`);
    return;
  }
  const res = await fetchImpl(path, {
    method: "POST",
    headers: headers(token),
    body: JSON.stringify(labelPayload(label)),
  });
  if (res.status === 201) {
    console.log(`created ${label.name} ${label.color}`);
    return;
  }
  const text = await res.text();
  const exists = res.status === 409 ||
    /already been taken/i.test(text);
  if (!exists) {
    throw new Error(`create label ${label.name}: ${res.status} ${text}`);
  }
  const put = await fetchImpl(`${path}/${encodeURIComponent(label.name)}`, {
    method: "PUT",
    headers: headers(token),
    body: JSON.stringify(labelPayload(label)),
  });
  if (!put.ok) {
    throw new Error(
      `update label ${label.name}: ${put.status} ${await put.text()}`,
    );
  }
  console.log(`updated ${label.name} ${label.color}`);
}

async function main(env: NodeJS.ProcessEnv = process.env) {
  const token = env.GITLAB_TOKEN || env.GITLAB_GROUP_ACCESS_TOKEN || "";
  const project = env.CI_PROJECT_ID || "";
  if (!token) throw new Error("GITLAB_TOKEN required");
  if (!project) throw new Error("CI_PROJECT_ID required");
  console.log(
    `ensure-labels project=${project} labels=${LABEL_CATALOG.length} dryRun=${dryRun}`,
  );
  for (const label of LABEL_CATALOG) {
    await upsertLabel(label, { env });
  }
  console.log("done");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
