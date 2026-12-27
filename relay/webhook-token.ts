import type { IncomingMessage } from "node:http";

/**
 * Why a request's `x-gitlab-token` is refused, or `null` when it matches.
 *
 * Three routes are gated by the webhook token: the `/api/events` read, the
 * re-drive write, and the GitLab webhook itself. They answer 401 in their own
 * shapes, but what counts as a match, and that an unconfigured relay fails
 * closed rather than open, is one rule. The answer is the message the route
 * reports, so the wording cannot drift between them either.
 */
export function webhookTokenRefusal(
  req: IncomingMessage,
  env: NodeJS.ProcessEnv,
): "bad or missing x-gitlab-token" | "KIT_WEBHOOK_TOKEN unset" | null {
  const expected = (env.KIT_WEBHOOK_TOKEN || "").trim();
  // Fail closed: no token configured means no anonymous request is accepted.
  if (!expected) return "KIT_WEBHOOK_TOKEN unset";
  const got = String(req.headers["x-gitlab-token"] || "");
  return got === expected ? null : "bad or missing x-gitlab-token";
}
