#!/usr/bin/env node
/**
 * Create or update the agency labels on the current CI project from
 * `LABEL_CATALOG` (idempotent). GitLab label names are unique, so POST first
 * and PUT on conflict to refresh color/description as the catalog changes.
 *
 * Env: GITLAB_TOKEN | GITLAB_GROUP_ACCESS_TOKEN, CI_PROJECT_ID, CI_API_V4_URL
 * Flags: --dry-run
 */
import { LABEL_CATALOG, type LabelDefinition } from "../src/gitlab/labels.ts";

const HOST = process.env.GITLAB_HOST || "gitlab.techtailors.net";
const API = process.env.CI_API_V4_URL || `https://${HOST}/api/v4`;
const TOKEN = process.env.GITLAB_TOKEN ||
  process.env.GITLAB_GROUP_ACCESS_TOKEN || "";
const PROJECT = process.env.CI_PROJECT_ID || "";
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

function headers(): Record<string, string> {
  return {
    "PRIVATE-TOKEN": TOKEN,
    Accept: "application/json",
    "Content-Type": "application/json",
  };
}

async function upsertLabel(label: LabelDefinition): Promise<void> {
  const path = `${API}/projects/${encodeURIComponent(PROJECT)}/labels`;
  if (dryRun) {
    console.log(`would upsert ${label.name} ${label.color}`);
    return;
  }
  const res = await fetch(path, {
    method: "POST",
    headers: headers(),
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
  const put = await fetch(`${path}/${encodeURIComponent(label.name)}`, {
    method: "PUT",
    headers: headers(),
    body: JSON.stringify(labelPayload(label)),
  });
  if (!put.ok) {
    throw new Error(
      `update label ${label.name}: ${put.status} ${await put.text()}`,
    );
  }
  console.log(`updated ${label.name} ${label.color}`);
}

async function main() {
  if (!TOKEN) throw new Error("GITLAB_TOKEN required");
  if (!PROJECT) throw new Error("CI_PROJECT_ID required");
  console.log(
    `ensure-labels project=${PROJECT} labels=${LABEL_CATALOG.length} dryRun=${dryRun}`,
  );
  for (const label of LABEL_CATALOG) {
    await upsertLabel(label);
  }
  console.log("done");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
