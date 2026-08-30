import { roleFromLabels } from "../agents/identities.ts";
import type { AgentRole } from "../gitlab/labels.ts";
import { parseKitMentions } from "./mentions.ts";
import { roleFromKitUsername } from "./previous-agent.ts";

export type ResolveDispatchRolesOpts = {
  labels: string[];
  noteBody?: string;
  previousNoteAuthor?: string | null;
};

/**
 * Ordered unique roles for one dispatch event:
 * state (kit/status) first, then new mentions, then previous-agent if new.
 */
export function resolveDispatchRoles(
  opts: ResolveDispatchRolesOpts,
): AgentRole[] {
  const roles: AgentRole[] = [];
  const seen = new Set<AgentRole>();

  const push = (role: AgentRole | null | undefined) => {
    if (!role || seen.has(role)) return;
    seen.add(role);
    roles.push(role);
  };

  push(roleFromLabels(opts.labels));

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
