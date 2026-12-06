import type { KitRole } from "../roles.ts";
import { roleFromAgentUsername } from "./previous-agent.ts";

/**
 * Extract unique `@bot-*` agent roles from a note body, in first-seen order.
 * Supports plain `@bot-role` and GitLab-style markdown mention links.
 */
export function parseAgentMentions(body: string): KitRole[] {
  if (!body) return [];

  const found: KitRole[] = [];
  const seen = new Set<KitRole>();

  const add = (username: string) => {
    const role = roleFromAgentUsername(username);
    if (!role || seen.has(role)) return;
    seen.add(role);
    found.push(role);
  };

  // Walk left-to-right: markdown links or plain @bot-*
  const token = /\[([^\]]*)\]\(([^)]+)\)|@(bot-[a-z0-9-]+)/gi;
  for (const match of body.matchAll(token)) {
    if (match[3]) {
      add(match[3]);
      continue;
    }
    const text = match[1] ?? "";
    const url = match[2] ?? "";
    const fromText = text.match(/@?(bot-[a-z0-9-]+)/i);
    if (fromText?.[1]) {
      add(fromText[1]);
      continue;
    }
    const fromUrl = url.match(/(?:^|\/)(bot-[a-z0-9-]+)(?:\/?|[?#]|$)/i);
    if (fromUrl?.[1]) add(fromUrl[1]);
  }

  return found;
}
