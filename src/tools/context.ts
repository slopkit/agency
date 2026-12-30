/**
 * Flue-free `toolContextFromEnv`.
 *
 * `src/agents/shared.ts` is a Flue module (`"use agent"`, `@flue/runtime` at
 * the top), so an OpenCode adapter that imported the context builder from there
 * would drag Flue into the OpenCode session — the exact thing this split
 * exists to avoid. `shared.ts` re-exports this, so the Flue importers and
 * tests are unchanged.
 */
import { undraftTitle } from "../gitlab/client.ts";
import { forgeFromEnv, forgeTokenFromEnv } from "../forge/from-env.ts";
import { verdictCheck } from "../forge/verdict-checks.ts";
import { errorMessage } from "../errors.ts";
import { KIT, isStatusLabel, parseMrStatus } from "../gitlab/labels.ts";
import type { KitRole } from "../roles.ts";
import { attachSessionFooter } from "./core/gitlab-actions.ts";
import type { ToolContext } from "./types.ts";

export function toolContextFromEnv(
  role: KitRole,
  opts?: {
    projectId?: string;
    projectPath?: string;
    mrIid?: number;
    commitSha?: string;
    runDate?: string;
  },
): ToolContext {
  const projectId = opts?.projectId || process.env.CI_PROJECT_ID ||
    process.env.GITHUB_REPOSITORY || "";
  const projectPath = opts?.projectPath?.trim() || "";
  const mrIid = opts?.mrIid && opts.mrIid > 0
    ? opts.mrIid
    : Number(process.env.CI_MERGE_REQUEST_IID || "0");
  const token = forgeTokenFromEnv();
  const forge = forgeFromEnv(projectId);

  const identityMode = process.env.KIT_IDENTITY_MODE?.trim();
  return {
    role,
    projectId,
    ...(projectPath ? { projectPath } : {}),
    mrIid,
    ...(identityMode === "single" || identityMode === "per-role" ||
        identityMode === "machine-users"
      ? { identityMode }
      : {}),
    ...(opts?.commitSha || process.env.KIT_COMMIT_SHA
      ? { commitSha: opts?.commitSha || process.env.KIT_COMMIT_SHA }
      : {}),
    ...(opts?.runDate ? { runDate: opts.runDate } : {}),
    forge,
    getCurrentLabels: async () => {
      if (!token || !projectId || !mrIid) return [];
      try {
        return (await forge.getChange(mrIid)).labels;
      } catch {
        return [];
      }
    },
    getLabelEvents: () => {
      if (!token || !projectId || !mrIid) return Promise.resolve([]);
      return forge.listLabelEvents(mrIid);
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
      const mr = await forge.getChange(mrIid);
      // A durable step cut off before it was recorded runs again when the
      // session comes back, still holding the `from` it read the first time. By
      // then another role may have moved the MR, and this write would take its
      // status away: rig!224 lost `deploy-approved` that way when a runtime
      // rollout replaced the pod mid-call. `to` still passes, so a replay can
      // finish the side effects after a label write that landed.
      if (!mr.labels.includes(from) && !mr.labels.includes(to)) {
        const current = parseMrStatus(mr.labels);
        console.log(
          `[setStatus] ${from} → ${to} not written: MR is at ${current ?? "no status"}`,
        );
        return { current };
      }
      const next = mr.labels.filter((l) => !isStatusLabel(l)).concat([to]);
      // The documentation marker outlives the status it was born from: the
      // merge strip removes `status::*` and leaves this, which is how a merged
      // MR still reports whether the documentation step ran.
      if (
        sideEffects.includes("mark_documented") && !next.includes(KIT.documented)
      ) {
        next.push(KIT.documented);
      }
      // Combined labels+draft PUT left GitLab `Draft:` titles in place.
      await forge.updateChange(mrIid, { labels: next });
      const check = verdictCheck(role, from, to);
      if (check && mr.headSha) {
        // A check the forge refuses must not undo or fail the status change.
        await forge.setCommitCheck({ ...check, sha: mr.headSha, url: mr.url })
          .catch((error: unknown) =>
            console.error(`[setStatus] ${check.name} not published: ${errorMessage(error)}`)
          );
      }
      if (
        sideEffects.includes("ensure_draft") ||
        sideEffects.includes("undraft")
      ) {
        const draft = sideEffects.includes("ensure_draft");
        const stripped = undraftTitle(mr.title);
        await forge.updateChange(mrIid, {
          draft,
          title: draft ? `Draft: ${stripped}` : stripped,
        });
      }
      if (sideEffects.includes("note_changes_requested")) {
        await forge.addChangeNote(
          mrIid,
          attachSessionFooter(
            `**SlopKit Reviewer:** changes requested (\`${from}\` → \`${to}\`).`,
            {
              role,
              projectId,
              mrIid,
              ...(identityMode === "single" ? { identityMode } : {}),
            },
          ),
        );
      }
      console.log(
        `[setStatus] ${from} → ${to} sideEffects=${sideEffects.join(",")}`,
      );
    },
  };
}
