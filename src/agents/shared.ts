import { useModel, useSandbox, useTool } from "@flue/runtime";
import { local } from "@flue/runtime/node";
import { getProjectModel } from "../config/model.ts";
import { createGitLabClient } from "../gitlab/client.ts";
import type { AgentRole } from "../gitlab/labels.ts";
import { createToolsForRole } from "../tools/create-tools.ts";
import type { ToolContext } from "../tools/types.ts";

const SHARED_INSTRUCTIONS = `
## SlopKit rules
- Work under \`.slopkit/\` (specs, plans, notes). Keep GitLab issues/MRs in sync via tools and sync jobs.
- Do not run unrestricted \`glab\` / GitLab CLI for mutations. Use mounted tools only (especially \`mr_set_status\`).
- Status changes are a state machine: one \`mr_set_status\` call also applies draft/undraft and review approve/request-changes side effects.
- Review/test rounds are capped at 5 since the last \`status::blocked\` (counted from MR label history). On budget exhaustion, transition to blocked and stop.
- Only a human can leave \`status::blocked\` by setting the next status.
`.trim();

export function mountAgentRuntime(
  role: AgentRole,
  options?: { model?: string },
): void {
  useModel(getProjectModel({ agentModel: options?.model }));
  useSandbox(
    local({
      env: {
        GITLAB_TOKEN: process.env.GITLAB_TOKEN ||
          process.env.GITLAB_GROUP_ACCESS_TOKEN || "",
        CI_PROJECT_ID: process.env.CI_PROJECT_ID || "",
        CI_MERGE_REQUEST_IID: process.env.CI_MERGE_REQUEST_IID || "",
        FLUE_MODEL: process.env.FLUE_MODEL || "",
      },
    }),
  );

  const ctx = toolContextFromEnv(role);
  for (const tool of createToolsForRole(role, ctx)) {
    useTool(tool);
  }
}

export function toolContextFromEnv(role: AgentRole): ToolContext {
  const apiUrl = process.env.CI_API_V4_URL ||
    `https://${process.env.GITLAB_HOST || "gitlab.techtailors.net"}/api/v4`;
  const token = process.env.GITLAB_TOKEN ||
    process.env.GITLAB_GROUP_ACCESS_TOKEN || "";
  const projectId = process.env.CI_PROJECT_ID || "";
  const mrIid = Number(process.env.CI_MERGE_REQUEST_IID || "0");
  const gitlab = createGitLabClient({ apiUrl, projectId, token });

  return {
    role,
    projectId,
    mrIid,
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
      // Label swap: remove other status::* then add target (side effects wired in later hardening)
      const labels = await (async () => {
        const url = `${apiUrl}/projects/${
          encodeURIComponent(projectId)
        }/merge_requests/${mrIid}`;
        const res = await fetch(url, { headers: { "PRIVATE-TOKEN": token } });
        if (!res.ok) throw new Error(`fetch MR failed: ${res.status}`);
        return (await res.json() as { labels?: string[] }).labels ?? [];
      })();
      const next = labels.filter((l) => !l.startsWith("status::")).concat([to]);
      const put = await fetch(
        `${apiUrl}/projects/${
          encodeURIComponent(projectId)
        }/merge_requests/${mrIid}`,
        {
          method: "PUT",
          headers: {
            "PRIVATE-TOKEN": token,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ labels: next.join(",") }),
        },
      );
      if (!put.ok) {
        throw new Error(`set labels failed: ${put.status} ${await put.text()}`);
      }
      console.log(
        `[setStatus] ${from} → ${to} sideEffects=${sideEffects.join(",")}`,
      );
    },
  };
}

export function agentInstructions(roleBlurb: string): string {
  return `${roleBlurb}\n\n${SHARED_INSTRUCTIONS}`;
}
