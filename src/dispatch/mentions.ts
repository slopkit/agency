import type { AgentRole } from "../gitlab/labels.ts";
import { roleFromKitUsername } from "./previous-agent.ts";

/**
 * Extract unique `@kit-*` agent roles from a note body, in first-seen order.
 * Supports plain `@kit-role` and GitLab-style markdown mention links.
 */
export function parseKitMentions(body: string): AgentRole[] {
  if (!body) return [];

  const found: AgentRole[] = [];
  const seen = new Set<AgentRole>();

  const add = (username: string) => {
    const role = roleFromKitUsername(username);
    if (!role || seen.has(role)) return;
    seen.add(role);
    found.push(role);
  };

  // Walk left-to-right: markdown links or plain @kit-*
  const token = /\[([^\]]*)\]\(([^)]+)\)|@(kit-[a-z0-9-]+)/gi;
  for (const match of body.matchAll(token)) {
    if (match[3]) {
      add(match[3]);
      continue;
    }
    const text = match[1] ?? "";
    const url = match[2] ?? "";
    const fromText = text.match(/@?(kit-[a-z0-9-]+)/i);
    if (fromText?.[1]) {
      add(fromText[1]);
      continue;
    }
    const fromUrl = url.match(/(?:^|\/)(kit-[a-z0-9-]+)(?:\/?|[?#]|$)/i);
    if (fromUrl?.[1]) add(fromUrl[1]);
  }

  return found;
}
