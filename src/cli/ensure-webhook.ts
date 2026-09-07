#!/usr/bin/env node
/**
 * Ensure a GitLab project webhook points at the SlopKit relay
 * (push + note + MR + issue).
 *
 * Env:
 *   KIT_WEBHOOK_URL — e.g. https://relay.slopkit.dev/hooks/gitlab
 *   GITLAB_TOKEN, CI_PROJECT_ID (or pass --project-id=)
 *   KIT_WEBHOOK_TOKEN — optional secret token header
 */
import { createGitLabClient } from "../gitlab/client.ts";

async function main() {
  const url = (process.env.KIT_WEBHOOK_URL || "").trim();
  if (!url) {
    console.log("ensure-webhook: KIT_WEBHOOK_URL unset — skip");
    process.exit(0);
  }
  const token = process.env.GITLAB_TOKEN ||
    process.env.GITLAB_GROUP_ACCESS_TOKEN || "";
  // Prefer an explicit --project-id= (integration tests target a child while
  // CI_PROJECT_ID is still the agency job's project).
  const projectId =
    process.argv.find((a) => a.startsWith("--project-id="))?.slice(13) ||
    process.env.CI_PROJECT_ID ||
    "";
  const apiUrl = process.env.CI_API_V4_URL ||
    `https://${process.env.GITLAB_HOST || "gitlab.techtailors.net"}/api/v4`;
  if (!projectId) {
    throw new Error("CI_PROJECT_ID required (or --project-id=)");
  }
  if (!token) {
    console.warn(
      "ensure-webhook: GITLAB_TOKEN / GITLAB_GROUP_ACCESS_TOKEN unset — skip (set a group api token so the relay hook can be registered)",
    );
    process.exit(0);
  }

  const gitlab = createGitLabClient({ apiUrl, projectId, token });
  const result = await gitlab.ensureProjectWebhook({
    url,
    token: process.env.KIT_WEBHOOK_TOKEN || undefined,
  });
  console.log(`ensure-webhook: ${result.action} id=${result.id} url=${url}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
