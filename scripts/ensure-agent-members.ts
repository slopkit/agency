#!/usr/bin/env node
/**
 * Add kit-* agent users as Maintainer on the current CI project (idempotent).
 *
 * Env: GITLAB_TOKEN, CI_PROJECT_ID, GITLAB_HOST
 * Flags: --dry-run
 */
import { AGENT_IDENTITIES, type AgentIdentity } from "../src/agents/identities.ts";
import { isAgentRole } from "../src/roles.ts";

/**
 * Identities that get Maintainer on the current CI project. Non-MR roles
 * (e.g. the steward) are group-scoped by `ensure-agent-identities.ts` and must
 * not receive write access on every enrolled child project.
 */
export function memberRoles(
  identities: readonly AgentIdentity[] = AGENT_IDENTITIES,
): AgentIdentity[] {
  return identities.filter((id) => isAgentRole(id.role));
}

const HOST = process.env.GITLAB_HOST || "gitlab.techtailors.net";
const API = process.env.CI_API_V4_URL || `https://${HOST}/api/v4`;
const TOKEN = process.env.GITLAB_TOKEN ||
  process.env.GITLAB_GROUP_ACCESS_TOKEN || "";
const PROJECT = process.env.CI_PROJECT_ID || "";
const MAINTAINER = 40;
const dryRun = process.argv.includes("--dry-run");

function headers(): Record<string, string> {
  return {
    "PRIVATE-TOKEN": TOKEN,
    Accept: "application/json",
    "Content-Type": "application/json",
  };
}

async function findUserId(username: string): Promise<number | null> {
  const res = await fetch(
    `${API}/users?username=${encodeURIComponent(username)}`,
    { headers: headers() },
  );
  if (!res.ok) throw new Error(`users ${username}: ${res.status}`);
  const list = await res.json() as Array<{ id: number; username: string }>;
  return list.find((u) => u.username === username)?.id ?? null;
}

async function ensureProjectMember(
  userId: number,
  username: string,
): Promise<void> {
  const path =
    `${API}/projects/${encodeURIComponent(PROJECT)}/members`;
  if (dryRun) {
    console.log(`would add ${username} (#${userId}) as maintainer`);
    return;
  }
  const res = await fetch(path, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ user_id: userId, access_level: MAINTAINER }),
  });
  const text = await res.text();
  if (res.status === 201) {
    console.log(`added ${username} (#${userId}) as maintainer`);
    return;
  }
  if (
    res.status === 409 || res.status === 400 ||
    text.toLowerCase().includes("already")
  ) {
    const put = await fetch(`${path}/${userId}`, {
      method: "PUT",
      headers: headers(),
      body: JSON.stringify({ access_level: MAINTAINER }),
    });
    console.log(
      `${username} already member (access update ${put.status})`,
    );
    return;
  }
  throw new Error(`add member ${username}: ${res.status} ${text}`);
}

async function main() {
  if (!TOKEN) throw new Error("GITLAB_TOKEN required");
  if (!PROJECT) throw new Error("CI_PROJECT_ID required");
  console.log(
    `ensure-agent-members project=${PROJECT} dryRun=${dryRun}`,
  );
  for (const id of memberRoles()) {
    const userId = await findUserId(id.username);
    if (!userId) {
      console.log(`skip ${id.username}: user not found (run kit:ensure-identities)`);
      continue;
    }
    await ensureProjectMember(userId, id.username);
  }
  console.log("done");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
