/**
 * Which role wrote an agent note, recorded in the note itself.
 *
 * In `single` mode every role posts as one account, so the author cannot say
 * which role spoke. Every note an agent posts carries a hidden marker naming
 * its role. A reader trusts the marker only on a note written by one of the
 * connection's own accounts, so a person cannot type it to pass as a role.
 */
const MARKER = /<!-- agency:role=([a-z][a-z0-9-]{0,30}) -->/;

export function roleMarker(role: string): string {
  return `<!-- agency:role=${role} -->`;
}

/** `body` with the role marker appended. Idempotent. */
export function withRoleMarker(body: string, role: string): string {
  if (!role || MARKER.test(body)) return body;
  return `${body.trimEnd()}\n\n${roleMarker(role)}`;
}

/** The role a body's marker names, or null. Trust it only for our accounts. */
export function markedRole(body: string | undefined | null): string | null {
  return MARKER.exec(body ?? "")?.[1] ?? null;
}
