/**
 * The live half of the agent identity checks: exact username lookup, the
 * inherited group member list and each direct project grant.
 *
 * Shared by the manual `check-agent-access` checker and the nightly
 * `identity-roster` report so both read the instance through one HTTP path and
 * one page walk rather than two copies that can drift.
 */
import {
  attemptsSuffix,
  gitlabPages,
  gitlabRead,
  responseAttempts,
  type GitLabApiCall,
} from "../gitlab/http.ts";

/** Where to read and as whom; the caller resolves the endpoint and credential. */
export type AccessCall = GitLabApiCall;

/** One GET against the instance, with its parsed body, raw status and attempts. */
export async function accessGet(
  call: AccessCall,
  path: string,
): Promise<{ status: number; json: unknown; attempts: number }> {
  return await gitlabRead({ ...call, path }, async (res) => {
    const attempts = responseAttempts(res);
    const text = await res.text();
    let json: unknown = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        // non-JSON body
      }
    }
    return { status: res.status, json, attempts };
  });
}

/**
 * The numeric id of the user whose username is exactly `username`, or null.
 *
 * An empty answer is conclusive; a partial match is not the user. The search
 * is case-insensitive and includes bot users, so a different username starting
 * with the queried one can come back — it reads as absent.
 */
export async function findUserId(
  call: AccessCall,
  username: string,
): Promise<number | null> {
  const { status, json, attempts } = await accessGet(
    call,
    `/users?username=${encodeURIComponent(username)}`,
  );
  if (status !== 200 || !Array.isArray(json)) {
    throw new Error(
      `list users ${username}: ${status}${attemptsSuffix(attempts)}`,
    );
  }
  const hit = json.find((u: { username?: string }) => u.username === username);
  return hit ? (hit as { id: number }).id : null;
}

type Member = { id: number; access_level: number };

/** Every inherited member at their highest group level, all pages walked. */
export async function listGroupMembers(
  call: AccessCall,
  group: string,
): Promise<Map<number, number>> {
  const { items } = await gitlabPages<Member>({
    ...call,
    path: `/groups/${encodeURIComponent(group)}/members/all?per_page=100`,
    pageSize: 100,
    error: `list group members ${group}`,
  });
  return new Map(items.map((m) => [m.id, m.access_level]));
}

/** A user's direct level on a project, 0 when not a member. */
export async function projectAccessLevel(
  call: AccessCall,
  project: string,
  userId: number,
): Promise<number> {
  const enc = encodeURIComponent(project);
  const { status, json, attempts } = await accessGet(
    call,
    `/projects/${enc}/members/all/${userId}`,
  );
  // 404 is "not a member" — the level a gap reports, not a throw.
  if (status === 404) return 0;
  if (status !== 200 || !json || typeof json !== "object") {
    throw new Error(
      `get project member ${project}/${userId}: ${status}${
        attemptsSuffix(attempts)
      }`,
    );
  }
  return (json as { access_level?: number }).access_level ?? 0;
}
