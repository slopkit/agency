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
import type { AgentRole } from "../gitlab/labels.ts";
import { peekMemoryDigest } from "../memory/peek.ts";
import { recordRunTimeline, timelineEnv } from "../memory/run-timeline.ts";
import unslop from "../skills/unslop/SKILL.md";
import { createToolsForRole } from "../tools/create-tools.ts";
import { createStartNoteLatch } from "../tools/core/announce.ts";
import { toolContextFromEnv } from "../tools/context.ts";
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

/**
 * Survey runs have no MR at all, while mention and state-machine runs do, so
 * the mode is explicit: inferring it from `mrIid` would misread a survey that
 * the relay queued against an MR.
 */
export const janitorInitialDataSchema = v.object({
  projectId: v.string(),
  projectPath: v.optional(v.string()),
  role: v.string(),
  mrIid: v.optional(v.number()),
  commitSha: v.optional(v.string()),
  date: v.optional(v.string()),
  mode: v.optional(v.picklist(["survey", "mention", "mr", "agent"])),
  /** Optional path or area a manual run was pointed at. */
  focus: v.optional(v.string()),
  noteBody: v.optional(v.string()),
  author: v.optional(v.string()),
  mrTitle: v.optional(v.string()),
  mrUrl: v.optional(v.string()),
});
export type JanitorInitialData = v.InferOutput<
  typeof janitorInitialDataSchema
>;

/**
 * The relay sends the generic `agent` mode for both label wakes and mentions,
 * so the trigger shape decides: a note body or author means a human mentioned
 * the role; otherwise an MR wake is the state lane. Explicit survey/mr modes
 * win.
 */
export function resolveJanitorMode(
  input: Pick<JanitorInitialData, "mode" | "noteBody" | "author">,
  mrIid: number,
): "survey" | "mention" | "mr" {
  if (input.mode === "survey") return "survey";
  if (input.mode === "mr") return "mr";
  if (input.mode === "mention") return "mention";
  if (mrIid > 0) {
    return input.noteBody || input.author ? "mention" : "mr";
  }
  return "survey";
}

const GLAB_MUTATION_RULE =
  "- Do not run unrestricted `glab` / GitLab CLI for mutations. Use mounted tools only (especially `mr_set_status` and, when merging, `mr_merge`).";

const STEWARD_GLAB_RULE =
  "- You MAY use `glab` for reads and to reply on MRs (`glab mr note`); never use it to change MR status or merge.";

const JANITOR_MERGE_RULE =
  "- You merge only `kit::refactor` MRs, at `status::deploy-approved` with a green latest pipeline and no conflicts. Never merge any other MR. Never approve or unapprove an MR yourself. A red pipeline is a fix job, not a merge.";

const MERGE_GATE_RULE =
  "- Merging needs `status::deploy-approved` and a green latest pipeline (or none). No human approval is involved — agents merge their own work. Documenter may also merge `kit::docs` from `status::approved` when `kit::preview` is absent. A red pipeline is a fix job, not a merge. Conflicts: merge the target branch into this MR, resolve, push, wait for green, merge.";

const ASK_HUMAN_RULE =
  "- Human interaction is for questions only. When a decision, a missing credential, or an ambiguity stops you, call `mr_ask_human` with the question: it applies `human::question` and posts the question on the MR. A human reply clears the label and wakes you. An open question blocks `mr_merge`, so never merge over one.";

const ANNOUNCE_RULE =
  "- Say what you are starting, once: when this wake will change something — a file, a branch, an MR, a merge — call `mr_announce` with one short sentence naming that work, before the read that takes minutes. When the wake asks nothing of this role — the state it would change is already set, another role owns the lane, the answer changes nothing — post no note. One per wake: a second `mr_announce` in the same turn answers `already_announced` and posts nothing.";

const STEWARD_ANNOUNCE_RULE =
  "- Say what you are starting, once: when the wake names an MR you will act on — a mention on a merge request — reply there with one short `glab mr note` naming that work, before the read that takes minutes. When the wake asks nothing of this role, reply with nothing; a daily run names no MR, so it announces nothing. One per wake.";

const SHARED_INSTRUCTIONS = `
## SlopKit rules
- Shell commands already run in the project checkout (\`CI_PROJECT_DIR\`); do not \`cd\` into it first.
- Work under \`.slopkit/\` (specs, plans, notes). Keep GitLab issues/MRs in sync via tools and sync jobs.
${GLAB_MUTATION_RULE}
- To put file changes on the **current MR** branch, call \`git_push_branch\` with \`commitMessage\` + \`paths\` and omit \`branch\` — the tool resolves that MR's source branch (checkout is often detached HEAD). After \`mr_open_draft\`, pass \`branch\` (the new docs/plan branch). Document mode checks out the default branch, not a docs branch.
${MERGE_GATE_RULE}
${ASK_HUMAN_RULE}
${ANNOUNCE_RULE}
- Do not spend turns debating whether push is allowed.
- Talk to the human with \`mr_comment\` for summaries, and \`mr_ask_human\` when you need an answer. Do not stay silent when you are blocked.
- Prefer one short action loop per CI run: change files → push (if needed) → \`mr_comment\` / \`mr_set_status\` → stop. Avoid long re-planning loops.
- Right-size work: tiny changes → one \`kit::task\` (no milestone/epic fan-out). Prefer fewer MRs; each epic/task costs a full agent loop.
- Apply the \`unslop\` skill to every human-facing note and written artifact (SPEC, plans, comments).
- Status changes are a state machine: one \`mr_set_status\` call also applies draft/undraft side effects and posts the changes-requested note. Your \`status::approved\` is a signal to the tester, not a GitLab approval.
- Review/test rounds are capped at 10 since the last human answer or \`status::blocked\` (counted from MR label history). On budget exhaustion, call \`mr_ask_human\` with what keeps looping and stop; a human answer opens a fresh budget.
- \`status::blocked\` is a person's stop, not yours: agents never set it, and only a human leaves it.
- Session state (round count, notes) persists across CI invocations on the same MR via Flue \`usePersistentState\` — do not re-ask for facts already recorded.
- Group memory wiki: use \`memory_read\` / \`memory_write\` / \`memory_search\` / \`memory_list\` (shared vs your role scope). Timeline entries are written automatically after each run.
`.trim();

/**
 * Shared rules, swapping the glab-mutation ban for the steward carve-out and
 * the merge rule for the janitor's refactor lane.
 */
export function sharedInstructionsForRole(role?: KitRole): string {
  if (role === "steward") {
    return SHARED_INSTRUCTIONS
      .replace(GLAB_MUTATION_RULE, STEWARD_GLAB_RULE)
      .replace(ANNOUNCE_RULE, STEWARD_ANNOUNCE_RULE);
  }
  if (role === "janitor") {
    return SHARED_INSTRUCTIONS.replace(
      MERGE_GATE_RULE,
      JANITOR_MERGE_RULE,
    );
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
  // "This turn already announced its work." Cleared at every wake, so the
  // latch is per turn and a second wake on the same session announces again.
  const [startNotePosted, setStartNotePosted] = usePersistentState(
    "startNotePosted",
    false,
  );

  useAgentStart(() => {
    setRound((previous) => previous + 1);
    setStartNotePosted(false);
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

  return {
    initial,
    projectId,
    mrIid,
    commitSha,
    round,
    notes,
    setNotes,
    role,
    // Rides the render, so two announce calls in one model response still
    // post one note; the persisted flag reaches the renders after this one.
    startNoteLatch: createStartNoteLatch(startNotePosted, () =>
      setStartNotePosted(true)),
  };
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
  for (const tool of createToolsForRole(role, ctx, {
    startNoteLatch: base.startNoteLatch,
  })) {
    useTool(tool);
  }
  return base;
}

// The context builder lives in the Flue-free `src/tools/context.ts` so the
// OpenCode adapters can import it without pulling `@flue/runtime` in. Re-export
// keeps every existing importer unchanged.
export { toolContextFromEnv };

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
