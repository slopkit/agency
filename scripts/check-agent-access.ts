#!/usr/bin/env node
/**
 * Read-only check: does the live group/project access ladder still match what
 * `accessForRole` says it should be?
 *
 *   GITLAB_TOKEN=… node --experimental-strip-types scripts/check-agent-access.ts [--dry-run]
 *
 * Exits 0 when every identity sits at its declared level, 1 when any row
 * drifted (or a read failed), and prints one line per mismatch:
 *
 *   kit-steward slopkit/kit-memory: have 30, want 40
 *
 * It performs **no writes**: every request in this file is a GET. Fixing drift
 * is `scripts/ensure-agent-identities.ts`'s job.
 *
 * Why the list endpoints: the per-member group form
 * (`/groups/:id/members/all/:user_id`) answers `user_id is invalid` on this
 * instance, so the only reliable read is the paged member list. Identities are
 * stored by username (`AgentIdentity` carries no numeric id), so each one is
 * resolved through `/users?username=`.
 *
 * The expected ladder must be the *same function* the reconciler applies
 * (`ensure-agent-identities.ts` imports `OPERATOR_ROLE` internally, so the
 * operator's group-Owner row is included here without repeating that mapping).
 */
import { AGENT_IDENTITIES, type AgentIdentity } from "../src/agents/identities.ts";
import { gitlabApiUrl, gitlabToken } from "../src/gitlab/env.ts";
import { gitlabFetch, gitlabPages } from "../src/gitlab/http.ts";
import { accessForRole } from "./ensure-agent-identities.ts";

// Reading members needs Reporter, nothing more, and `gitlabToken` names the
// narrow variable first — so an inherited wider token cannot silently be used.
// It is read per request, not at import, so a test can vary the credential.
const GROUP = process.env.KIT_IDENTITIES_GROUP || "slopkit";
const dryRun = process.argv.includes("--dry-run");

/** One expected-vs-actual comparison; a row only exists when it differs. */
export type AccessRow = {
  username: string;
  /** `slopkit` for the group level, `slopkit/kit-memory` for a project. */
  scope: string;
  /** Level found on the instance; 0 means "not a member". */
  have: number;
  want: number;
};

export type ExpectedAccess = {
  group: number;
  projects: Record<string, number>;
};

export type ActualAccess = {
  group: number;
  /** Project path → level. A project absent from the map reads as 0. */
  projects: Record<string, number>;
};

/** Pure: diff a declared ladder against what the instance reports. */
export function diffAccess(
  expected: ExpectedAccess,
  actual: ActualAccess,
  username: string,
  group = GROUP,
): AccessRow[] {
  const rows: AccessRow[] = [];
  if (expected.group !== actual.group) {
    rows.push({ username, scope: group, have: actual.group, want: expected.group });
  }
  for (const [project, want] of Object.entries(expected.projects)) {
    const have = actual.projects[project] ?? 0;
    if (have !== want) rows.push({ username, scope: project, have, want });
  }
  return rows;
}

function call() {
  return {
    apiUrl: gitlabApiUrl(process.env, "pipeline"),
    token: gitlabToken(process.env),
    fetchFn: apiFetch,
  };
}

/** Test seam: one fetch for every API call, so a test can stub the instance. */
let apiFetch: typeof fetch = (...args) => fetch(...args);
export function setApiFetch(fn: typeof fetch): void {
  apiFetch = fn;
}

/**
 * One GET against the pipeline's instance.
 *
 * The status comes back rather than throwing, because "not a member" is a 404
 * this check reports as drift; only the callers that cannot tell a 404 from a
 * refusal throw. The endpoint and credential are read per call: this runs as a
 * CI job, so `CI_API_V4_URL` names the instance that dispatched it and
 * `GITLAB_HOST` is only the fallback.
 */
export async function apiGet(
  path: string,
): Promise<{ status: number; json: unknown }> {
  const res = await gitlabFetch({ ...call(), path });
  const text = await res.text();
  let json: unknown = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      // non-JSON body
    }
  }
  return { status: res.status, json };
}

async function userIdFor(username: string): Promise<number | null> {
  const { status, json } = await apiGet(
    `/users?username=${encodeURIComponent(username)}`,
  );
  if (status !== 200 || !Array.isArray(json)) {
    throw new Error(`list users ${username}: ${status}`);
  }
  const hit = json.find((u: { username?: string }) => u.username === username);
  return hit ? (hit as { id: number }).id : null;
}

type Member = { id: number; access_level: number };

async function groupMembers(): Promise<Map<number, number>> {
  const { items } = await gitlabPages<Member>({
    ...call(),
    path: `/groups/${encodeURIComponent(GROUP)}/members/all?per_page=100`,
    pageSize: 100,
    error: `list group members ${GROUP}`,
  });
  return new Map(items.map((m) => [m.id, m.access_level]));
}

async function projectLevel(
  project: string,
  userId: number,
): Promise<number> {
  const enc = encodeURIComponent(project);
  const { status, json } = await apiGet(
    `/projects/${enc}/members/all/${userId}`,
  );
  // 404 is "not a member" — exactly the drift we want to report, not a throw.
  if (status === 404) return 0;
  if (status !== 200 || !json || typeof json !== "object") {
    throw new Error(`get project member ${project}/${userId}: ${status}`);
  }
  return (json as { access_level?: number }).access_level ?? 0;
}

async function actualFor(
  identity: AgentIdentity,
  members: Map<number, number>,
): Promise<ActualAccess> {
  const userId = await userIdFor(identity.username);
  if (!userId) return { group: 0, projects: {} };
  const group = members.get(userId) ?? 0;
  const projects: Record<string, number> = {};
  for (const project of Object.keys(accessForRole(identity.role).projects)) {
    projects[project] = await projectLevel(project, userId);
  }
  return { group, projects };
}

async function main() {
  // A dry run is a plan, not an action: no token, no request, exit 0.
  if (dryRun) {
    console.log(`check-agent-access group=${GROUP} dry-run=true`);
    for (const id of AGENT_IDENTITIES) {
      const want = accessForRole(id.role);
      console.log(
        `would check ${id.username}: group ${want.group}` +
          Object.entries(want.projects)
            .map(([p, l]) => `, ${p} ${l}`)
            .join(""),
      );
    }
    return;
  }
  if (!call().token) {
    console.error("ERROR: GITLAB_TOKEN or GITLAB_GROUP_ACCESS_TOKEN not set");
    process.exit(1);
  }
  console.log(`check-agent-access group=${GROUP} dry-run=false`);

  const members = await groupMembers();
  const rows: AccessRow[] = [];
  for (const identity of AGENT_IDENTITIES) {
    const actual = await actualFor(identity, members);
    rows.push(
      ...diffAccess(accessForRole(identity.role), actual, identity.username),
    );
  }

  for (const row of rows) {
    console.log(`${row.username} ${row.scope}: have ${row.have}, want ${row.want}`);
  }
  if (rows.length === 0) {
    console.log("access matches the declared ladder");
    return;
  }
  console.log(`${rows.length} mismatch(es)`);
  process.exit(1);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
