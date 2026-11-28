#!/usr/bin/env node
/**
 * Add kit-* agent users to the current CI project (idempotent): the seven MR
 * roles as Maintainer, the operator as Owner.
 *
 * Env: GITLAB_TOKEN, CI_PROJECT_ID, CI_API_V4_URL, GITLAB_HOST
 * Flags: --dry-run
 *
 * Runs as a CI job, so the endpoint is the pipeline's: `gitlabApiUrl` in
 * pipeline mode, where `CI_API_V4_URL` outranks `GITLAB_HOST`.
 */
import {
  AGENT_IDENTITIES,
  type AgentIdentity,
} from "../src/agents/identities.ts";
import { gitlabApiUrl, gitlabToken } from "../src/gitlab/env.ts";
import { gitlabFetch } from "../src/gitlab/http.ts";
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

const MAINTAINER = 40;
const dryRun = process.argv.includes("--dry-run");

function accessLabel(level: number): string {
  return level === OWNER ? "owner" : level === MAINTAINER ? "maintainer" : `${level}`;
}

/**
 * The pipeline's instance, its credential and the project, read per call: this
 * runs as a CI job, so `CI_API_V4_URL` names the instance that dispatched it,
 * `GITLAB_HOST` is only the fallback, and the credential comes from the shared
 * rule rather than a module-level copy a test cannot vary.
 */
function call() {
  return {
    apiUrl: gitlabApiUrl(process.env, "pipeline"),
    token: gitlabToken(process.env),
    project: process.env.CI_PROJECT_ID || "",
  };
}

/** Test seam: one fetch for every API call, so a test can stub the instance. */
let apiFetch: typeof fetch = (...args) => fetch(...args);
export function setApiFetch(fn: typeof fetch): void {
  apiFetch = fn;
}

async function findUserId(username: string): Promise<number | null> {
  const res = await gitlabFetch({
    ...call(),
    path: `/users?username=${encodeURIComponent(username)}`,
    fetchFn: apiFetch,
  });
  if (!res.ok) throw new Error(`users ${username}: ${res.status}`);
  const list = await res.json() as Array<{ id: number; username: string }>;
  return list.find((u) => u.username === username)?.id ?? null;
}

/**
 * The access level a user *effectively* holds on this project, inherited
 * membership included, or `null` when it cannot be read.
 */
async function effectiveAccess(userId: number): Promise<number | null> {
  const { project } = call();
  const res = await gitlabFetch({
    ...call(),
    path: `/projects/${encodeURIComponent(project)}/members/all/${userId}`,
    fetchFn: apiFetch,
  });
  if (!res.ok) return null;
  const body = await res.json() as { access_level?: number };
  return typeof body.access_level === "number" ? body.access_level : null;
}

/**
 * True when the user already holds at least `accessLevel` on this project,
 * through a direct membership or one inherited from a parent group.
 *
 * The token that runs this job (the group bot, Maintainer) cannot *write* an
 * Owner membership at all: `POST /projects/:id/members` with
 * `access_level: 50` answers 403 (job 81742). The operator is a group Owner,
 * so that write is redundant rather than forbidden — but the job only skips
 * when the read proves the level is held. A 403 that leaves the user short is
 * still an error, so the grant is proven instead of assumed.
 */
async function alreadyHolds(
  userId: number,
  username: string,
  accessLevel: number,
): Promise<boolean> {
  const effective = await effectiveAccess(userId);
  if (effective === null || effective < accessLevel) return false;
  console.log(
    `${username} already holds ${accessLabel(effective)} on the project (no direct member added)`,
  );
  return true;
}

export async function ensureProjectMember(
  userId: number,
  username: string,
  accessLevel: number,
): Promise<void> {
  const { project } = call();
  const path = `/projects/${encodeURIComponent(project)}/members`;
  const label = accessLabel(accessLevel);
  if (dryRun) {
    console.log(`would add ${username} (#${userId}) as ${label}`);
    return;
  }
  // Read before writing: a level already held needs no write, and provoking
  // the 403 the token cannot win is noise, not a grant.
  if (await alreadyHolds(userId, username, accessLevel)) return;
  const res = await gitlabFetch({
    ...call(),
    path,
    method: "POST",
    body: { user_id: userId, access_level: accessLevel },
    fetchFn: apiFetch,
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
    const put = await gitlabFetch({
      ...call(),
      path: `${path}/${userId}`,
      method: "PUT",
      body: { access_level: accessLevel },
      fetchFn: apiFetch,
    });
    const putText = await put.text();
    if (put.ok) {
      console.log(`${username} already member (access updated to ${label})`);
      return;
    }
    // An update the token may not make leaves the level unchanged — check what
    // the user actually holds rather than trusting the status code.
    if (await alreadyHolds(userId, username, accessLevel)) return;
    throw new Error(`update member ${username}: ${put.status} ${putText}`);
  }
  // A grant that landed between the read and the write still counts.
  if (await alreadyHolds(userId, username, accessLevel)) return;
  throw new Error(`add member ${username}: ${res.status} ${text}`);
}

async function main() {
  const { token, project } = call();
  if (!token) throw new Error("GITLAB_TOKEN required");
  if (!project) throw new Error("CI_PROJECT_ID required");
  console.log(
    `ensure-agent-members project=${project} dryRun=${dryRun}`,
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
