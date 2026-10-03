import { roleFromLabels } from "../agents/identities.ts";
import type { KitRole } from "../roles.ts";
import { parseKitMentions } from "./mentions.ts";
import { roleFromKitUsername } from "./previous-agent.ts";

export type ResolveDispatchRolesOpts = {
  labels: string[];
  noteBody?: string;
  previousNoteAuthor?: string | null;
  /** Merged/closed MRs: mentions + previous kit author only. */
  ignoreStateRole?: boolean;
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

  if (!opts.ignoreStateRole) {
    push(roleFromLabels(opts.labels));
  }

  if (opts.noteBody !== undefined) {
    for (const role of parseKitMentions(opts.noteBody)) {
      push(role);
    }
  }

  if (opts.previousNoteAuthor != null && opts.previousNoteAuthor !== "") {
    push(roleFromKitUsername(opts.previousNoteAuthor));
  }

  return roles;
}
