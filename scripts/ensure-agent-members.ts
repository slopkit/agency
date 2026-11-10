#!/usr/bin/env node
/**
 * Add kit-* agent users to the current CI project (idempotent): the seven MR
 * roles as Maintainer, the operator as Owner.
 *
 * Env: GITLAB_TOKEN, CI_PROJECT_ID, GITLAB_HOST
 * Flags: --dry-run
 */
import {
  AGENT_IDENTITIES,
  type AgentIdentity,
} from "../src/agents/identities.ts";
import { isAgentRole, OPERATOR_ROLE } from "../src/roles.ts";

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

/**
 * The operator is deliberately granted **Owner** (50) here, wider than the MR
 * roles' Maintainer. This runs against the direction of epic
 * `relay-and-token-hardening`, but the spec asks the operator to edit
 * protected branches and change group membership, so it is the decision
 * (confirmed with the human on `relay-and-token-hardening`), not an accident.
 * Narrowing it later is this constant plus `accessForRole("operator")` in
 * `ensure-agent-identities.ts`.
 */
export const OWNER = 50;

/**
 * `{ identity, accessLevel }` pairs the job applies to the current CI project.
 * Kept pure and exported so the 40-vs-50 split is testable without `main()`.
 * The operator is resolved separately: `memberRoles()` means "MR roles only"
 * and asserts that contract, and the operator is an `IdentityRole`, not an
 * `AgentRole`. A list without the operator simply produces no operator grant —
 * the job stays runnable if the identity has not been created yet.
 */
export function memberGrants(
  identities: readonly AgentIdentity[] = AGENT_IDENTITIES,
): Array<{ identity: AgentIdentity; accessLevel: number }> {
  const grants = memberRoles(identities).map((identity) => ({
    identity,
    accessLevel: MAINTAINER,
  }));
  const operator = identities.find((id) => id.role === OPERATOR_ROLE);
  if (operator) {
    grants.push({ identity: operator, accessLevel: OWNER });
  }
  return grants;
}

const HOST = process.env.GITLAB_HOST || "gitlab.techtailors.net";
const API = process.env.CI_API_V4_URL || `https://${HOST}/api/v4`;
const TOKEN = process.env.GITLAB_TOKEN ||
  process.env.GITLAB_GROUP_ACCESS_TOKEN || "";
const PROJECT = process.env.CI_PROJECT_ID || "";
const MAINTAINER = 40;
const dryRun = process.argv.includes("--dry-run");

function accessLabel(level: number): string {
  return level === OWNER ? "owner" : level === MAINTAINER ? "maintainer" : `${level}`;
}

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

/**
 * The access level a user *effectively* holds on this project, inherited
 * membership included, or `null` when it cannot be read.
 */
async function effectiveAccess(userId: number): Promise<number | null> {
  const res = await fetch(
    `${API}/projects/${encodeURIComponent(PROJECT)}/members/all/${userId}`,
    { headers: headers() },
  );
  if (!res.ok) return null;
  const body = await res.json() as { access_level?: number };
  return typeof body.access_level === "number" ? body.access_level : null;
}

/**
 * A group Owner already owns every project in the group, and the token that
 * runs this job (the group bot, Maintainer) is not allowed to *write* an Owner
 * membership: `POST /projects/:id/members` with `access_level: 50` answers 403
 * (job 81742). Accept that only when the user already holds the requested level
 * through a higher grant — a 403 that leaves them short is still an error, so
 * the job keeps proving the grant instead of trusting the group.
 */
async function coveredByHigherGrant(
  userId: number,
  username: string,
  accessLevel: number,
): Promise<boolean> {
  const effective = await effectiveAccess(userId);
  if (effective === null || effective < accessLevel) return false;
  console.log(
    `${username} already ${accessLabel(effective)} through a group grant (no direct member added)`,
  );
  return true;
}

async function ensureProjectMember(
  userId: number,
  username: string,
  accessLevel: number,
): Promise<void> {
  const path =
    `${API}/projects/${encodeURIComponent(PROJECT)}/members`;
  const label = accessLabel(accessLevel);
  if (dryRun) {
    console.log(`would add ${username} (#${userId}) as ${label}`);
    return;
  }
  const res = await fetch(path, {
    method: "POST",
    headers: headers(),
    body: JSON.stringify({ user_id: userId, access_level: accessLevel }),
  });
  const text = await res.text();
  if (res.status === 201) {
    console.log(`added ${username} (#${userId}) as ${label}`);
    return;
  }
  if (
    res.status === 409 || res.status === 400 ||
    text.toLowerCase().includes("already")
  ) {
    const put = await fetch(`${path}/${userId}`, {
      method: "PUT",
      headers: headers(),
      body: JSON.stringify({ access_level: accessLevel }),
    });
    console.log(
      `${username} already member (access update ${put.status})`,
    );
    // An update the token may not make leaves the level unchanged — check what
    // the user actually holds rather than trusting the status code.
    if (!put.ok && !(await coveredByHigherGrant(userId, username, accessLevel))) {
      throw new Error(
        `update member ${username}: ${put.status} ${await put.text()}`,
      );
    }
    return;
  }
  if (!res.ok && (await coveredByHigherGrant(userId, username, accessLevel))) {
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
  for (const { identity, accessLevel } of memberGrants()) {
    const userId = await findUserId(identity.username);
    if (!userId) {
      console.log(
        `skip ${identity.username}: user not found (run kit:ensure-identities)`,
      );
      continue;
    }
    await ensureProjectMember(userId, identity.username, accessLevel);
  }
  console.log("done");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
