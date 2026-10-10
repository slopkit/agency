"use agent";
import {
  useAgentFinish,
  useAgentStart,
  useInitialData,
  useModel,
  usePersistentState,
  useSandbox,
  useSkill,
  useTool,
} from "@flue/runtime";
import { local } from "@flue/runtime/node";
import * as v from "valibot";
import { getProjectModel } from "../config/model.ts";
import { createGitLabClient, undraftTitle } from "../gitlab/client.ts";
import type { AgentRole } from "../gitlab/labels.ts";
import { peekMemoryDigest } from "../memory/peek.ts";
import { recordRunTimeline, timelineEnv } from "../memory/run-timeline.ts";
import unslop from "../skills/unslop/SKILL.md";
import { createToolsForRole } from "../tools/create-tools.ts";
import { attachSessionFooter } from "../tools/gitlab-actions.ts";
import type { ToolContext } from "../tools/types.ts";
import type { KitRole } from "../roles.ts";

export const kitAgentInitialDataSchema = v.optional(
  v.object({
    projectId: v.string(),
    mrIid: v.number(),
    role: v.string(),
    commitSha: v.optional(v.string()),
    // The runtime records `v.safeParse(schema, triggerContext).output` as the
    // creation data, and `v.object` drops undeclared keys, so anything the
    // agent module reads from `useInitialData()` has to be declared here. The
    // timeline writer needs both to find `kit-memory` and to label its entry.
    projectPath: v.optional(v.string()),
    namespace: v.optional(v.string()),
  }),
);

export type KitAgentInitialData = v.InferOutput<
  typeof kitAgentInitialDataSchema
>;

export const stewardInitialDataSchema = v.object({
  projectId: v.string(),
  projectPath: v.optional(v.string()),
  role: v.string(),
  date: v.string(),
  mode: v.picklist(["daily", "mention"]),
  mentionProjectId: v.optional(v.string()),
  mentionProjectPath: v.optional(v.string()),
  mrIid: v.optional(v.number()),
  mrId: v.optional(v.number()),
  noteId: v.optional(v.number()),
  author: v.optional(v.string()),
  noteBody: v.optional(v.string()),
  mrTitle: v.optional(v.string()),
  mrUrl: v.optional(v.string()),
});
export type StewardInitialData = v.InferOutput<
  typeof stewardInitialDataSchema
>;

export const guardianInitialDataSchema = v.object({
  projectId: v.string(),
  projectPath: v.optional(v.string()),
  role: v.string(),
  mrIid: v.optional(v.number()),
  commitSha: v.optional(v.string()),
  date: v.optional(v.string()),
  mode: v.optional(v.picklist(["daily", "merge"])),
});
export type GuardianInitialData = v.InferOutput<
  typeof guardianInitialDataSchema
>;

const GLAB_MUTATION_RULE =
  "- Do not run unrestricted `glab` / GitLab CLI for mutations. Use mounted tools only (especially `mr_set_status` and, when merging, `mr_merge`).";

const STEWARD_GLAB_RULE =
  "- You MAY use `glab` for reads and to reply on MRs (`glab mr note`); never use it to change MR status or merge.";

const SHARED_INSTRUCTIONS = `
## SlopKit rules
- Work under \`.slopkit/\` (specs, plans, notes). Keep GitLab issues/MRs in sync via tools and sync jobs.
${GLAB_MUTATION_RULE}
- To put file changes on the **current MR** branch, call \`git_push_branch\` with \`commitMessage\` + \`paths\` and omit \`branch\` — the tool resolves that MR's source branch (checkout is often detached HEAD). After \`mr_open_draft\`, pass \`branch\` (the new docs/plan branch). Document mode checks out the default branch, not a docs branch.
- After \`status::deploy-approved\`, merge with \`mr_merge\` when the latest pipeline is green, or when there is no pipeline. Documenter may also merge \`kit::docs\` from \`status::approved\` when \`kit::preview\` is absent. A red pipeline is a fix job, not a merge. Conflicts: merge the target branch into this MR, resolve, push, wait for green, merge.
- Do not spend turns debating whether push is allowed.
- Talk to the human with \`mr_comment\` (questions, summaries, asks). Do not stay silent when you need input.
- Prefer one short action loop per CI run: change files → push (if needed) → \`mr_comment\` / \`mr_set_status\` → stop. Avoid long re-planning loops.
- Right-size work: tiny changes → one \`kit::task\` (no milestone/epic fan-out). Prefer fewer MRs; each epic/task costs a full agent loop.
- Apply the \`unslop\` skill to every human-facing note and written artifact (SPEC, plans, comments).
- Status changes are a state machine: one \`mr_set_status\` call also applies draft/undraft and review approve/request-changes side effects.
- Review/test rounds are capped at 5 since the last \`status::blocked\` (counted from MR label history). On budget exhaustion, transition to blocked and stop.
- Only a human can leave \`status::blocked\` by setting the next status.
- Session state (round count, notes) persists across CI invocations on the same MR via Flue \`usePersistentState\` — do not re-ask for facts already recorded.
- Group memory wiki: use \`memory_read\` / \`memory_write\` / \`memory_search\` / \`memory_list\` (shared vs your role scope). Timeline entries are written automatically after each run.
`.trim();

/**
 * Shared rules, swapping the glab-mutation ban for the steward carve-out.
 * The steward may read and reply on MRs but must never change status or merge.
 */
export function sharedInstructionsForRole(role?: KitRole): string {
  if (role === "steward") {
    return SHARED_INSTRUCTIONS.replace(GLAB_MUTATION_RULE, STEWARD_GLAB_RULE);
  }
  return SHARED_INSTRUCTIONS;
}

/**
 * Mount model, sandbox (project checkout), skills shared by every role, and
 * durable session state. Conversation identity comes from \`flue run --id\`
 * (stable per GitLab MR global id + role — history kept across CI runs).
 */
export function mountAgentBase(role: KitRole, options?: { model?: string }) {
  useModel(getProjectModel({ agentModel: options?.model }));
  useSkill(unslop);

  const initial = useInitialData<Record<string, unknown> | undefined>();
  const projectRoot = process.env.CI_PROJECT_DIR || process.cwd();
  const projectId = typeof initial?.projectId === "string" && initial.projectId
    ? initial.projectId
    : process.env.CI_PROJECT_ID || "";
  const mrIid = typeof initial?.mrIid === "number"
    ? initial.mrIid
    : Number(process.env.CI_MERGE_REQUEST_IID || "0");
  const commitSha = typeof initial?.commitSha === "string" && initial.commitSha
    ? initial.commitSha
    : process.env.KIT_COMMIT_SHA || "";
  // The layer's `contextEnv` resolves before the trigger context arrives, so
  // these two are empty in `process.env` while the session context carries
  // them (see `timelineEnv`).
  const projectPath = typeof initial?.projectPath === "string" && initial.projectPath
    ? initial.projectPath
    : process.env.CI_PROJECT_PATH || "";
  const namespace = typeof initial?.namespace === "string" && initial.namespace
    ? initial.namespace
    : process.env.CI_PROJECT_NAMESPACE || "";
  useSandbox(
    local({
      // Prefer the child checkout when agency sources are copied elsewhere.
      cwd: projectRoot,
      env: {
        GITLAB_TOKEN: process.env.GITLAB_TOKEN ||
          process.env.GITLAB_GROUP_ACCESS_TOKEN || "",
        CI_PROJECT_ID: projectId,
        CI_MERGE_REQUEST_IID: mrIid > 0 ? String(mrIid) : "",
        KIT_COMMIT_SHA: commitSha,
        CI_PROJECT_PATH: process.env.CI_PROJECT_PATH || "",
        CI_PROJECT_NAMESPACE: process.env.CI_PROJECT_NAMESPACE || "",
        KIT_MEMORY_GROUP: process.env.KIT_MEMORY_GROUP || "",
        FLUE_MODEL: process.env.FLUE_MODEL || "",
        FLUE_DATABASE_URL: process.env.FLUE_DATABASE_URL ||
          process.env.DATABASE_URL || "",
        CI_PROJECT_DIR: projectRoot,
        // The runtime sets these to the base layer's CA bundle
        // (`/etc/ssl/certs/ca-bundle.crt`). The local sandbox allowlist drops
        // them, so inherit them here or `git fetch` fails with
        // "unable to get local issuer certificate".
        GIT_SSL_CAINFO: process.env.GIT_SSL_CAINFO,
        SSL_CERT_FILE: process.env.SSL_CERT_FILE,
        NIX_SSL_CERT_FILE: process.env.NIX_SSL_CERT_FILE,
        NODE_EXTRA_CA_CERTS: process.env.NODE_EXTRA_CA_CERTS,
        CURL_CA_BUNDLE: process.env.CURL_CA_BUNDLE,
      },
    }),
  );

  const [round, setRound] = usePersistentState("round", 0);
  const [notes, setNotes] = usePersistentState<string[]>("sessionNotes", []);
  const [bootstrapped, setBootstrapped] = usePersistentState(
    "bootstrapped",
    false,
  );

  useAgentStart(async () => {
    setRound((previous) => previous + 1);
    if (!bootstrapped) {
      setNotes((previous) => [
        ...previous,
        `session start project=${projectId} mr=${mrIid} role=${role}`,
      ]);
      setBootstrapped(true);
    }
  });

  // The role timeline the session digest reads is written here, once per run
  // and never at the cost of the run: the hook fires at every would-stop and
  // `recordRunTimeline` swallows a failed wiki push (SPEC
  // steward-session-tooling item 2).
  useAgentFinish(async () => {
    await recordRunTimeline({
      role,
      commitSha,
      env: timelineEnv({ projectPath, namespace, projectRoot }),
    });
  });

  return { initial, projectId, mrIid, commitSha, round, notes, setNotes, role };
}

/**
 * Mount an MR role: base mounting plus the tools allowed by its ACL.
 * Behavior for existing MR roles is unchanged.
 */
export function mountAgentRuntime(role: AgentRole, options?: { model?: string }) {
  const base = mountAgentBase(role, options);
  const ctx = toolContextFromEnv(role, {
    projectId: base.projectId,
    mrIid: base.mrIid,
    ...(base.commitSha ? { commitSha: base.commitSha } : {}),
  });
  for (const tool of createToolsForRole(role, ctx)) {
    useTool(tool);
  }
  return base;
}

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

export function agentInstructions(
  roleBlurb: string,
  session?: { round: number; notes: string[]; role?: KitRole },
): string {
  const sessionBlock = session
    ? `\n\n## Session (persisted)\n- Round: ${session.round}\n- Notes:\n${
      session.notes.length
        ? session.notes.map((n) => `  - ${n}`).join("\n")
        : "  - (none yet)"
    }`
    : "";
  const role = session?.role;
  const digest = role ? peekMemoryDigest(role) : "";
  const digestBlock = digest ? `\n\n${digest}` : "";
  return `${roleBlurb}\n\n${sharedInstructionsForRole(role)}${sessionBlock}${digestBlock}`;
}
