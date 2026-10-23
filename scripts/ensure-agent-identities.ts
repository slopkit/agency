#!/usr/bin/env node
/**
 * Create/update kit-* GitLab users, avatars, group membership, and PAT CI vars.
 *
 * Env: GITLAB_TOKEN (admin), GITLAB_HOST, KIT_IDENTITIES_GROUP (default slopkit)
 * Flags: --dry-run  --rotate
 */
import { readFile } from "node:fs/promises";
import {
  AGENT_IDENTITIES,
  type AgentIdentity,
  micahAvatarUrl,
} from "../src/agents/identities.ts";
import { OPERATOR_ROLE } from "../src/roles.ts";

const HOST = process.env.GITLAB_HOST || "gitlab.techtailors.net";
const API = process.env.CI_API_V4_URL || `https://${HOST}/api/v4`;
const TOKEN = process.env.GITLAB_TOKEN ||
  process.env.GITLAB_GROUP_ACCESS_TOKEN || "";
const GROUP = process.env.KIT_IDENTITIES_GROUP || "slopkit";
/** Which env var supplied TOKEN — named in a 403 so the fix is obvious. */
const TOKEN_VAR = process.env.GITLAB_TOKEN
  ? "GITLAB_TOKEN"
  : process.env.GITLAB_GROUP_ACCESS_TOKEN
  ? "GITLAB_GROUP_ACCESS_TOKEN"
  : "GITLAB_TOKEN";
/**
 * The CI variable a job expands *into* `GITLAB_TOKEN`. Its value is not visible
 * here (it arrives already expanded), so each job sets `KIT_TOKEN_SOURCE` to
 * name the group variable an operator should go and check.
 */
const TOKEN_SOURCE = process.env.KIT_TOKEN_SOURCE || TOKEN_VAR;
const MAINTAINER = 40;
const OWNER = 50;
const dryRun = process.argv.includes("--dry-run");
const rotate = process.argv.includes("--rotate");

/**
 * GitLab access level per role: group membership plus any direct project
 * memberships. Steward is a group Reporter (read-only everywhere) with direct
 * Maintainer on `slopkit/agency` and `slopkit/kit-memory` (it pushes its daily
 * page there). The operator is the opposite end: a group Owner, because it
 * must edit protected branches and change group membership. That is wider than
 * the MR agents' project Maintainer and deliberately runs against the
 * direction of epic `relay-and-token-hardening`; the narrowing, if it ever
 * comes, is this branch plus the operator grant in `ensure-agent-members.ts`.
 */
export function accessForRole(
  role: string,
): { group: number; projects: Record<string, number> } {
  if (role === "steward") {
    return {
      group: 20,
      projects: { "slopkit/agency": 40, "slopkit/kit-memory": 40 },
    };
  }
  if (role === OPERATOR_ROLE) {
    // No per-project entries: the group Owner grant already covers every
    // enrolled project, and a hand-kept project list would drift.
    return { group: OWNER, projects: {} };
  }
  return { group: MAINTAINER, projects: {} };
}

function headers(json = false, multipart = false): Record<string, string> {
  const h: Record<string, string> = {
    "PRIVATE-TOKEN": TOKEN,
    Accept: "application/json",
  };
  if (json && !multipart) h["Content-Type"] = "application/json";
  return h;
}

/** Test seam: one fetch for every API call, so a test can stub the instance. */
let apiFetch: typeof fetch = (...args) => fetch(...args);
export function setApiFetch(fn: typeof fetch): void {
  apiFetch = fn;
}

async function api(
  method: string,
  path: string,
  body?: unknown,
): Promise<{ status: number; json: unknown; text: string }> {
  const res = await apiFetch(`${API}${path}`, {
    method,
    headers: headers(body !== undefined && !(body instanceof FormData)),
    body: body instanceof FormData
      ? body
      : body !== undefined
      ? JSON.stringify(body)
      : undefined,
  });
  const text = await res.text();
  let json: unknown = null;
  if (text) {
    try {
      json = JSON.parse(text);
    } catch {
      // non-JSON body
    }
  }
  return { status: res.status, json, text };
}

async function findUserByUsername(
  username: string,
): Promise<{ id: number; username: string; name: string } | null> {
  const { status, json } = await api(
    "GET",
    `/users?username=${encodeURIComponent(username)}`,
  );
  if (status !== 200 || !Array.isArray(json)) {
    throw new Error(`list users ${username}: ${status}`);
  }
  const hit = json.find((u: { username?: string }) => u.username === username);
  return hit
    ? {
      id: (hit as { id: number }).id,
      username: (hit as { username: string }).username,
      name: (hit as { name: string }).name,
    }
    : null;
}

function randomPassword(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24));
  return Buffer.from(bytes).toString("base64url");
}

async function ensureUser(
  id: AgentIdentity,
): Promise<{ id: number; created: boolean }> {
  const existing = await findUserByUsername(id.username);
  if (existing) {
    if (!dryRun) {
      await api("PUT", `/users/${existing.id}`, {
        name: id.name,
        email: id.email,
        skip_reconfirmation: true,
      });
    }
    console.log(`user ${id.username}: exists #${existing.id} → name=${id.name}`);
    return { id: existing.id, created: false };
  }
  if (dryRun) {
    console.log(`user ${id.username}: would create`);
    return { id: 0, created: true };
  }
  const { status, json, text } = await api("POST", "/users", {
    username: id.username,
    name: id.name,
    email: id.email,
    password: randomPassword(),
    skip_confirmation: true,
    force_random_password: false,
  });
  if (status !== 201 || !json || typeof json !== "object") {
    throw new Error(`create user ${id.username}: ${status} ${text}`);
  }
  const userId = (json as { id: number }).id;
  console.log(`user ${id.username}: created #${userId}`);
  return { id: userId, created: true };
}

/**
 * The committed avatar must be a real PNG. A binary checked into git is easy to
 * mangle on the way in (a lossy text re-encode turns `89504e47…` into
 * `efbfbd…`), and nothing else notices: the identity tests assert only the path.
 * Prefer a `<avatarPath>.b64` sidecar when present — text survives any channel —
 * then the PNG itself, then the pinned Micah URL. `src/agents/avatars.test.ts`
 * makes a bad blob visible in CI.
 */
async function avatarBytes(id: AgentIdentity): Promise<Buffer> {
  const isPng = (b: Buffer) =>
    b.length > 2000 &&
    b.subarray(0, 8).equals(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
  try {
    const text = await readFile(`${id.avatarPath}.b64`, "utf8");
    const buf = Buffer.from(text.trim(), "base64");
    if (isPng(buf)) return buf;
    console.warn(`avatar ${id.username}: ${id.avatarPath}.b64 is not a valid PNG`);
  } catch {
    // No sidecar; fall through to the committed PNG.
  }
  try {
    const buf = await readFile(id.avatarPath);
    if (isPng(buf)) return buf;
    console.warn(
      `avatar ${id.username}: ${id.avatarPath} is not a valid PNG; fetching from Micah`,
    );
  } catch {
    console.warn(
      `avatar ${id.username}: ${id.avatarPath} missing; fetching from Micah`,
    );
  }
  const res = await fetch(micahAvatarUrl(id.micah));
  if (!res.ok) throw new Error(`fetch avatar ${id.role}: ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

async function ensureAvatar(userId: number, id: AgentIdentity): Promise<void> {
  if (dryRun || !userId) {
    console.log(`avatar ${id.username}: ${dryRun ? "would upload" : "skip"}`);
    return;
  }
  const buf = await avatarBytes(id);
  const form = new FormData();
  form.append(
    "avatar",
    new Blob([buf], { type: "image/png" }),
    `${id.role}.png`,
  );
  const res = await fetch(`${API}/users/${userId}`, {
    method: "PUT",
    headers: headers(false, true),
    body: form,
  });
  if (!res.ok) {
    console.warn(
      `avatar ${id.username}: upload failed ${res.status} ${await res.text()}`,
    );
    return;
  }
  console.log(`avatar ${id.username}: uploaded`);
}

async function ensureGroupMember(
  userId: number,
  username: string,
  accessLevel: number,
): Promise<void> {
  if (dryRun || !userId) {
    console.log(`group ${GROUP}: would add ${username} (level ${accessLevel})`);
    return;
  }
  const enc = encodeURIComponent(GROUP);
  const { status, text } = await api("POST", `/groups/${enc}/members`, {
    user_id: userId,
    access_level: accessLevel,
  });
  if (status === 201) {
    console.log(`group ${GROUP}: added ${username} (level ${accessLevel})`);
    return;
  }
  if (status === 409 || text.includes("already exists") || status === 400) {
    // already a member — try access level update
    const put = await api("PUT", `/groups/${enc}/members/${userId}`, {
      access_level: accessLevel,
    });
    console.log(
      `group ${GROUP}: ${username} already member (update ${put.status})`,
    );
    return;
  }
  throw new Error(`group member ${username}: ${status} ${text}`);
}

async function ensureProjectMember(
  projectPath: string,
  userId: number,
  accessLevel: number,
): Promise<void> {
  if (dryRun || !userId) {
    console.log(`project ${projectPath}: would add #${userId} (level ${accessLevel})`);
    return;
  }
  const enc = encodeURIComponent(projectPath);
  const { status, text } = await api("POST", `/projects/${enc}/members`, {
    user_id: userId,
    access_level: accessLevel,
  });
  if (status === 201) {
    console.log(`project ${projectPath}: added #${userId} (level ${accessLevel})`);
    return;
  }
  if (status === 409 || text.includes("already exists") || status === 400) {
    const put = await api("PUT", `/projects/${enc}/members/${userId}`, {
      access_level: accessLevel,
    });
    console.log(
      `project ${projectPath}: #${userId} already member (update ${put.status})`,
    );
    return;
  }
  throw new Error(`project member ${projectPath} #${userId}: ${status} ${text}`);
}

export async function getGroupVar(key: string): Promise<string | null> {
  const enc = encodeURIComponent(GROUP);
  const { status, json } = await api(
    "GET",
    `/groups/${enc}/variables/${encodeURIComponent(key)}`,
  );
  if (status === 404) return null;
  if (status !== 200 || !json || typeof json !== "object") {
    // Prefix stays greppable (`get var <key>: <status>`); the tail names the
    // credential so a 403 does not send someone hunting. Reading group
    // variables needs Owner/Maintainer on the group — the general group access
    // token is not enough, which is the 403 this used to report opaquely.
    throw new Error(
      `get var ${key}: ${status} (token: GITLAB_TOKEN from ${TOKEN_SOURCE}; needs Owner or Maintainer on the group to read group variables)`,
    );
  }
  return (json as { value?: string }).value ?? null;
}

export async function setGroupVar(key: string, value: string): Promise<void> {
  const enc = encodeURIComponent(GROUP);
  const existing = await getGroupVar(key);
  const body = {
    key,
    value,
    masked: true,
    // Must be available on unprotected MR/feature branches in child projects.
    protected: false,
    variable_type: "env_var",
  };
  if (dryRun) {
    console.log(`var ${key}: would ${existing ? "update" : "create"}`);
    return;
  }
  if (existing === null) {
    const { status, text } = await api("POST", `/groups/${enc}/variables`, body);
    if (status !== 201) {
      throw new Error(
        `create var ${key}: ${status} (token: GITLAB_TOKEN from ${TOKEN_SOURCE}; needs Owner or Maintainer on the group to write group variables) ${text}`,
      );
    }
    console.log(`var ${key}: created (masked)`);
  } else {
    const { status, text } = await api(
      "PUT",
      `/groups/${enc}/variables/${encodeURIComponent(key)}`,
      body,
    );
    if (status !== 200) {
      throw new Error(
        `update var ${key}: ${status} (token: GITLAB_TOKEN from ${TOKEN_SOURCE}; needs Owner or Maintainer on the group to write group variables) ${text}`,
      );
    }
    console.log(`var ${key}: updated (masked)`);
  }
}

/**
 * Mint/refresh a role's PAT CI variable.
 *
 * Fail closed when the variable is absent and `--rotate` was not passed. This
 * used to fall straight through to `POST /users/:id/personal_access_tokens`,
 * which means "a token that cannot read group variables" silently rotated
 * every role's PAT — the exact failure this job was meant to report, not
 * commit. Reading a variable and minting one are different privileges: absent
 * could be a 403 masking a 404, and we cannot tell them apart from here.
 */
export async function ensurePat(
  userId: number,
  id: AgentIdentity,
): Promise<void> {
  if (dryRun) {
    console.log(
      rotate
        ? `pat ${id.username}: would rotate + set ${id.tokenVar}`
        : `pat ${id.username}: would keep ${id.tokenVar} (skips minting if absent; use --rotate)`,
    );
    return;
  }
  const existing = await getGroupVar(id.tokenVar);
  if (existing && !rotate) {
    // Still refresh flags (e.g. protected → false) without rotating the secret.
    await setGroupVar(id.tokenVar, existing);
    console.log(
      `pat ${id.username}: ${id.tokenVar} already set (flags refreshed; use --rotate to mint a new PAT)`,
    );
    return;
  }
  if (!rotate) {
    throw new Error(
      `${id.tokenVar} is missing and --rotate was not passed; refusing to mint a PAT. ` +
        `Fix group-variable access first (token: GITLAB_TOKEN from ${TOKEN_SOURCE}), ` +
        `then re-run; or pass --rotate to mint a new one deliberately.`,
    );
  }
  if (!userId) {
    console.log(`pat ${id.username}: would create + set ${id.tokenVar}`);
    return;
  }
  const expires = new Date();
  expires.setFullYear(expires.getFullYear() + 1);
  const { status, json, text } = await api(
    "POST",
    `/users/${userId}/personal_access_tokens`,
    {
      name: `kit-agency-${id.role}`,
      scopes: ["api", "read_repository", "write_repository"],
      expires_at: expires.toISOString().slice(0, 10),
    },
  );
  if (status !== 201 || !json || typeof json !== "object") {
    throw new Error(`create PAT ${id.username}: ${status} ${text}`);
  }
  const token = (json as { token?: string }).token;
  if (!token) throw new Error(`create PAT ${id.username}: no token in response`);
  await setGroupVar(id.tokenVar, token);
}

async function main() {
  if (!TOKEN) throw new Error("GITLAB_TOKEN (admin) required");
  console.log(
    `ensure-agent-identities group=${GROUP} dryRun=${dryRun} rotate=${rotate}`,
  );
  // Every identity in the list gets the same treatment — user, avatar, group
  // membership, per-role project grants, PAT. The operator is no exception:
  // its PAT is what `KIT_TOKEN_OPERATOR` ends up copying.
  for (const id of AGENT_IDENTITIES) {
    console.log(`\n--- ${id.name} ---`);
    const access = accessForRole(id.role);
    const user = await ensureUser(id);
    await ensureAvatar(user.id, id);
    await ensureGroupMember(user.id, id.username, access.group);
    for (const [project, level] of Object.entries(access.projects)) {
      await ensureProjectMember(project, user.id, level);
    }
    await ensurePat(user.id, id);
  }
  console.log("\ndone");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
