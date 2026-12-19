import { roleFromLabels } from "../agents/identities.ts";
import type { KitRole } from "../roles.ts";
import { parseAgentMentions } from "./mentions.ts";
import { roleFromAgentUsername } from "./previous-agent.ts";

export type ResolveDispatchRolesOpts = {
  labels: string[];
  noteBody?: string;
  /**
   * Already-parsed mentions, for a caller that had to read the body anyway.
   *
   * The relay decides whether a note is an operator request from the same list
   * it then dispatches, so passing it here keeps one answer to "which roles
   * does this note name" instead of parsing the body twice.
   */
  mentions?: KitRole[];
  previousNoteAuthor?: string | null;
  /**
   * The role the previous note's author acts for, already resolved against
   * the forge connection. Wins over `previousNoteAuthor`.
   */
  previousRole?: KitRole | null;
  /** Merged/closed MRs: mentions + previous kit author only. */
  ignoreStateRole?: boolean;
  /**
   * Operator notes: the mentions and nothing else.
   *
   * The operator asks for a specific role by naming it. Labels and the previous
   * note's author are how a *human's* note reaches whoever is next; reading them
   * for an operator note would dispatch roles it did not ask for.
   */
  mentionsOnly?: boolean;
};

/**
 * Ordered unique roles for one dispatch event:
 * state (kit/status) first, then new mentions, then previous-agent if new.
 */
export function resolveDispatchRoles(
  opts: ResolveDispatchRolesOpts,
): KitRole[] {
  const roles: KitRole[] = [];
  const seen = new Set<KitRole>();

  const push = (role: KitRole | null | undefined) => {
    if (!role || seen.has(role)) return;
    seen.add(role);
    roles.push(role);
  };

  if (!opts.ignoreStateRole && !opts.mentionsOnly) {
    push(roleFromLabels(opts.labels));
  }

  const mentions = opts.mentions ??
    (opts.noteBody !== undefined ? parseAgentMentions(opts.noteBody) : []);
  for (const role of mentions) {
    push(role);
  }

  if (!opts.mentionsOnly && opts.previousRole !== undefined) {
    push(opts.previousRole);
  } else if (
    !opts.mentionsOnly && opts.previousNoteAuthor != null &&
    opts.previousNoteAuthor !== ""
  ) {
    push(roleFromAgentUsername(opts.previousNoteAuthor));
  }

  return roles;
}
