/**
 * Who acts for each role on a connection, which forge accounts are ours, and
 * how a person summons a role.
 *
 * These answers come from the connection's configured identities, so the same
 * code serves a GitHub App acting for every role and SlopKit's `bot-<role>`
 * users on GitLab.
 */
import type { IdentityRole } from "../agents/identities.ts";
import type { PreflightIdentities } from "../agent-ci/preflight.ts";
import { markedRole } from "../forge/note-role.ts";
import { isKitRole, type KitRole } from "../roles.ts";
import type { ForgeConnection, ForgeIdentity } from "./types.ts";

/** The account a role acts as on this connection, if it has one. */
export function identityFor(
  connection: ForgeConnection,
  role: IdentityRole,
): ForgeIdentity | undefined {
  if (connection.identityMode === "single") return connection.shared;
  return connection.roles?.[role];
}

/** The credential for work that belongs to no role. */
export function serviceIdentity(
  connection: ForgeConnection,
): { username?: string; tokenRef: string; appId?: string } | undefined {
  return connection.service ?? connection.shared;
}

/**
 * The handle people type after `@`. A GitHub App acts as `<slug>[bot]` but is
 * mentioned as `@<slug>`.
 */
export function mentionHandle(username: string): string {
  return username.replace(/\[bot\]$/i, "");
}

const same = (a: string | undefined, b: string | undefined) =>
  !!a && !!b && mentionHandle(a).toLowerCase() === mentionHandle(b).toLowerCase();

/**
 * Whether an account is one of ours, and for which role.
 *
 * - `{ role }`: a role's own account (`per-role`, `machine-users`).
 * - `{ role: null }`: ours, but it speaks for no single role: the `single`
 *   identity, the service account, a listed machine account, or a name the
 *   connection's `machinePattern` matches. The relay records which role wrote
 *   what, so the caller asks it, not the username.
 * - `null`: not ours.
 */
export function ownAccount(
  connection: ForgeConnection,
  username: string | undefined,
): { role: IdentityRole | null } | null {
  if (!username) return null;
  if (connection.identityMode !== "single") {
    for (const [role, identity] of Object.entries(connection.roles ?? {})) {
      if (same(identity?.username, username)) {
        return { role: role as IdentityRole };
      }
    }
  }
  if (same(connection.shared?.username, username)) return { role: null };
  if (same(connection.service?.username, username)) return { role: null };
  if (connection.machineUsernames?.some((name) => same(name, username))) {
    return { role: null };
  }
  if (
    connection.machinePattern &&
    new RegExp(connection.machinePattern, "i").test(username)
  ) {
    return { role: null };
  }
  return null;
}

/** The dispatchable role an account acts for, or null. */
export function roleOfAccount(
  connection: ForgeConnection,
  username: string | undefined | null,
): KitRole | null {
  const role = ownAccount(connection, username ?? undefined)?.role;
  return role && isKitRole(role) ? role : null;
}

/**
 * The role a note was written as: its role marker when one of our accounts
 * wrote it, else the role its author's account acts for. A marker on a
 * person's note is ignored.
 */
export function noteRoleOf(
  connection: ForgeConnection,
  note: { author?: string | null; body?: string | null },
): KitRole | null {
  const account = ownAccount(connection, note.author ?? undefined);
  if (!account) return null;
  const marked = markedRole(note.body);
  if (marked && isKitRole(marked)) return marked;
  return account.role && isKitRole(account.role) ? account.role : null;
}

/** Preflight's identity answers for one connection. */
export function preflightIdentities(
  connection: ForgeConnection,
): PreflightIdentities {
  return {
    isMachine: (user) => isMachineActor(connection, user),
    accountRole: (username) => roleOfAccount(connection, username),
    noteRole: (note) => noteRoleOf(connection, note),
  };
}

/**
 * Whether an author is a machine rather than a person: one of our accounts,
 * or an account the forge itself flags as a bot.
 */
export function isMachineActor(
  connection: ForgeConnection,
  actor: { username?: string; bot?: boolean } | null | undefined,
): boolean {
  if (!actor) return false;
  return actor.bot === true || ownAccount(connection, actor.username) !== null;
}

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * The roles a note summons, in first-seen order without repeats.
 *
 * Three spellings:
 *
 * - `@<identity> <role>`, where the identity is the `single` account or the
 *   service account: `@agency reviewer`.
 * - `/agency <role>` at the start of a line.
 * - `@<role-account>` in the `per-role` and `machine-users` modes:
 *   `@bot-reviewer`, also inside a GitLab markdown mention link.
 *
 * Words that name no role are ignored, so `@agency thanks` summons nobody.
 */
export function summonedRoles(
  connection: ForgeConnection,
  body: string,
): KitRole[] {
  if (!body) return [];
  const found: Array<{ at: number; role: KitRole }> = [];
  const add = (at: number, role: string) => {
    const normalized = role.toLowerCase();
    if (isKitRole(normalized)) found.push({ at, role: normalized });
  };

  const sharedHandles = [connection.shared?.username, connection.service?.username]
    .filter((name): name is string => !!name)
    .map((name) => escape(mentionHandle(name)));
  if (sharedHandles.length > 0) {
    const named = new RegExp(
      `(?:^|[^\\w@/-])@(?:${sharedHandles.join("|")})\\b[\\s,:]+([a-z][a-z0-9-]*)`,
      "gi",
    );
    for (const m of body.matchAll(named)) add(m.index ?? 0, m[1] as string);
  }

  for (const m of body.matchAll(/^[ \t]*\/agency[ \t]+([a-z][a-z0-9-]*)/gim)) {
    add(m.index ?? 0, m[1] as string);
  }

  if (connection.identityMode !== "single") {
    const byHandle = new Map<string, string>();
    for (const [role, identity] of Object.entries(connection.roles ?? {})) {
      if (identity?.username) {
        byHandle.set(mentionHandle(identity.username).toLowerCase(), role);
      }
    }
    if (byHandle.size > 0) {
      const handles = [...byHandle.keys()].map(escape).join("|");
      // A plain `@bot-reviewer`, or a markdown link whose text or URL names
      // the account (GitLab renders mentions that way in some clients).
      const pattern = new RegExp(
        `\\[([^\\]]*)\\]\\(([^)]+)\\)|@(${handles})(?![\\w-])`,
        "gi",
      );
      const inLink = new RegExp(`(?:@|/|^)(${handles})(?![\\w-])`, "i");
      for (const m of body.matchAll(pattern)) {
        const handle = m[3] ??
          inLink.exec(m[1] ?? "")?.[1] ??
          inLink.exec(m[2] ?? "")?.[1];
        const role = handle ? byHandle.get(handle.toLowerCase()) : undefined;
        if (role) add(m.index ?? 0, role);
      }
    }
  }

  const roles: KitRole[] = [];
  for (const { role } of found.sort((a, b) => a.at - b.at)) {
    if (!roles.includes(role)) roles.push(role);
  }
  return roles;
}
