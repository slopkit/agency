/**
 * Flue-free `toolContextFromEnv`.
 *
 * `src/agents/shared.ts` is a Flue module (`"use agent"`, `@flue/runtime` at
 * the top), so an OpenCode adapter that imported the context builder from there
 * would drag Flue into the OpenCode session — the exact thing this split
 * exists to avoid. `shared.ts` re-exports this, so the Flue importers and
 * tests are unchanged.
 */
import { createGitLabClient, undraftTitle } from "../gitlab/client.ts";
import type { KitRole } from "../roles.ts";
import { attachSessionFooter } from "./core/gitlab-actions.ts";
import type { ToolContext } from "./types.ts";

export function toolContextFromEnv(
  role: KitRole,
  opts?: { projectId?: string; mrIid?: number; commitSha?: string },
): ToolContext {
  const host = process.env.GITLAB_HOST?.trim();
  const apiUrl = host
    ? `https://${host}/api/v4`
    : (process.env.CI_API_V4_URL || "https://gitlab.techtailors.net/api/v4");
  const token = process.env.GITLAB_TOKEN ||
    process.env.GITLAB_GROUP_ACCESS_TOKEN || "";
  const projectId = opts?.projectId || process.env.CI_PROJECT_ID || "";
  const mrIid = opts?.mrIid && opts.mrIid > 0
    ? opts.mrIid
    : Number(process.env.CI_MERGE_REQUEST_IID || "0");
  const gitlab = createGitLabClient({ apiUrl, projectId, token });

  return {
    role,
    projectId,
    mrIid,
    ...(opts?.commitSha || process.env.KIT_COMMIT_SHA
      ? { commitSha: opts?.commitSha || process.env.KIT_COMMIT_SHA }
      : {}),
    gitlab,
    getCurrentLabels: async () => {
      if (!token || !projectId || !mrIid) return [];
      const url = `${apiUrl}/projects/${
        encodeURIComponent(projectId)
      }/merge_requests/${mrIid}`;
      const res = await fetch(url, { headers: { "PRIVATE-TOKEN": token } });
      if (!res.ok) return [];
      const data = await res.json() as { labels?: string[] };
      return data.labels ?? [];
    },
    getLabelEvents: () => {
      if (!token || !projectId || !mrIid) return Promise.resolve([]);
      return gitlab.fetchMrLabelEvents(mrIid);
    },
    applyStatusChange: async ({ from, to, sideEffects }) => {
      if (!token || !projectId || !mrIid) {
        console.log(
          `[setStatus] dry-run ${from} → ${to} effects=${
            sideEffects.join(",")
          }`,
        );
        return;
      }
      const mr = await gitlab.getMergeRequest(mrIid);
      const next = mr.labels.filter((l) => !l.startsWith("status::")).concat([
        to,
      ]);
      // Combined labels+draft PUT left GitLab `Draft:` titles in place.
      await gitlab.updateMergeRequest(mrIid, { labels: next.join(",") });
      if (
        sideEffects.includes("ensure_draft") ||
        sideEffects.includes("undraft")
      ) {
        const draft = sideEffects.includes("ensure_draft");
        const stripped = undraftTitle(mr.title);
        await gitlab.updateMergeRequest(mrIid, {
          draft,
          title: draft ? `Draft: ${stripped}` : stripped,
        });
      }
      if (sideEffects.includes("gitlab_approve")) {
        await gitlab.approveMergeRequest(mrIid);
      }
      if (sideEffects.includes("gitlab_request_changes")) {
        await gitlab.unapproveMergeRequest(mrIid);
        await gitlab.createMrNote(
          mrIid,
          attachSessionFooter(
            `**SlopKit Reviewer:** changes requested (\`${from}\` → \`${to}\`).`,
            { role, projectId, mrIid },
          ),
        );
      }
      if (sideEffects.includes("post_block_summary")) {
        await gitlab.createMrNote(
          mrIid,
          attachSessionFooter(
            `**SlopKit:** MR moved to \`${to}\` (from \`${from}\`). Round budget exhausted or agent blocked — a human must set the next status.`,
            { role, projectId, mrIid },
          ),
        );
      }
      console.log(
        `[setStatus] ${from} → ${to} sideEffects=${sideEffects.join(",")}`,
      );
    },
  };
}
