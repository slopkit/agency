"use agent";
import { forgeKindFromEnv } from "../forge/from-env.ts";
import { forgeText } from "../forge/vocabulary.ts";
import { createHash } from "node:crypto";
import {
  useAgentFinish,
  useAgentStart,
  useInitialData,
  useMcpConnection,
  useModel,
  usePersistentState,
  useSandbox,
  useSkill,
  useTool,
} from "@flue/runtime";
import * as v from "valibot";
import { getProjectModel } from "../config/model.ts";
import { errorMessage } from "../errors.ts";
import { gitlabToken } from "../gitlab/env.ts";
import type { AgentRole } from "../gitlab/labels.ts";
import { projectKnowledgeBlock } from "../indexer/prompt.ts";
import {
  builtinMemoryOnForge,
  INDEXER_MEMORY_TOOLS,
  MEMORY_ASK_SERVER,
  MEMORY_ASK_TOOLS,
  MEMORY_SERVER,
  memoryLayerFromEnv,
  memorySessionKey,
  memoryToolName,
  type MemoryBackend,
  type MemorySystem,
} from "../memory/backend.ts";
import {
  fetchMemoryStartup,
  memoryFetch,
  setMemoryTurn,
  type MemoryCaller,
} from "../memory/layer.ts";
import { peekMemoryDigest } from "../memory/peek.ts";
import { recordRunTimeline, timelineEnv } from "../memory/run-timeline.ts";
import {
  castWakeMarker,
  readSessionContext,
  redactToken,
  wakeMarkerLine,
  wakeMarkerPlanFromTurn,
  type WakeMarkerOutcome,
  type WakeMarkerPlan,
} from "../relay/wake-markers.ts";
import {
  ASK_INSTRUCTION,
  ASK_SERVER,
  ASK_TOOLS,
  askFetch,
  askUrlFromEnv,
} from "../runtime/ask-env.ts";
import {
  FEEDBACK_INSTRUCTION,
  feedbackEnabled,
} from "../runtime/feedback-env.ts";
import { useLayerSkill } from "../skills/layer-skill.ts";
import unslop from "../skills/unslop/SKILL.md";
import { createToolsForRole } from "../tools/create-tools.ts";
import { createStartNoteLatch } from "../tools/core/announce.ts";
import { toolContextFromEnv } from "../tools/context.ts";
import type { KitRole } from "../roles.ts";
import { sessionShell } from "./session-shell.ts";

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
    // The wake markers read these off the creation seed when the merged
    // session context is unreadable: the comment that carried the wake (null
    // on a wake with none), whether it owes a reply, and its kind. Not needed
    // for a normal turn — `context.json` carries the same fields per turn —
    // but dropping one here would silently move a marker to the MR.
    noteId: v.optional(v.nullable(v.number())),
    mode: v.optional(v.string()),
    wakeExpectsReply: v.optional(v.boolean()),
  }),
);

export type KitAgentInitialData = v.InferOutput<
  typeof kitAgentInitialDataSchema
>;

/** Fields a daily-or-mention conversation seed (steward, indexer) carries. */
const conversationInitialDataFields = {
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
};

export const stewardInitialDataSchema = v.object(conversationInitialDataFields);
export type StewardInitialData = v.InferOutput<typeof stewardInitialDataSchema>;

/**
 * The indexer's creation seed. It runs per project on a daily cron, and a
 * mention points it at one MR whose page it should correct.
 */
export const indexerInitialDataSchema = v.object(conversationInitialDataFields);
export type IndexerInitialData = v.InferOutput<typeof indexerInitialDataSchema>;

/** Fields every MR-wake seed carries, before the role's own mode and notes. */
const mrWakeInitialDataFields = {
  projectId: v.string(),
  projectPath: v.optional(v.string()),
  role: v.string(),
  mrIid: v.optional(v.number()),
  commitSha: v.optional(v.string()),
  date: v.optional(v.string()),
};

/** The mention facts a relay trigger attaches: note, author, and MR title and URL. */
const mentionInitialDataFields = {
  noteBody: v.optional(v.string()),
  author: v.optional(v.string()),
  mrTitle: v.optional(v.string()),
  mrUrl: v.optional(v.string()),
};

export const guardianInitialDataSchema = v.object({
  ...mrWakeInitialDataFields,
  // `agent` is the relay's generic MR-wake mode (a label transition, a red
  // pipeline). It is not a different kind of work — the wake message says
  // which — but parsing it keeps `mrIid` and the rest of the seed.
  mode: v.optional(v.picklist(["daily", "merge", "agent"])),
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
  ...mrWakeInitialDataFields,
  mode: v.optional(v.picklist(["survey", "mention", "mr", "agent"])),
  /** Optional path or area a manual run was pointed at. */
  focus: v.optional(v.string()),
  ...mentionInitialDataFields,
});
export type JanitorInitialData = v.InferOutput<typeof janitorInitialDataSchema>;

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
  "- Merging needs `status::deploy-approved` and a green latest pipeline (or none). No human approval is involved — agents merge their own work. Documenter may also merge `kit::docs` from `status::approved` when `kit::preview` is absent; it never merges the feature MR it documented. A red pipeline is a fix job, not a merge. Conflicts: merge the target branch into this MR, resolve, push, wait for green, merge.";

const ASK_HUMAN_RULE =
  "- Human interaction is for questions only. When a decision, a missing credential, or an ambiguity stops you, call `mr_ask_human` with the question: it applies `human::question` and posts the question on the MR. A human reply clears the label and wakes you. An open question blocks `mr_merge`, so never merge over one. When a check fails for a reason your change did not cause, restart it yourself, at most twice, before you ask.";

const ANNOUNCE_RULE =
  "- Say what you are starting, once: when this wake will change something — a file, a branch, an MR, a merge — call `mr_announce` with one short sentence naming that work, before the read that takes minutes. When the wake asks nothing of this role — the state it would change is already set, another role owns the lane, the answer changes nothing — post no note. One per wake: a second `mr_announce` in the same turn answers `already_announced` and posts nothing.";

const STEWARD_ANNOUNCE_RULE =
  "- Say what you are starting, once: when the wake names an MR you will act on — a mention on a merge request — reply there with one short `glab mr note` naming that work, before the read that takes minutes. When the wake asks nothing of this role, reply with nothing; a daily run names no MR, so it announces nothing. One per wake.";

/**
 * What a note is for. Stated as what the reader already has, so a role can
 * judge any sentence it is about to write; each role's skill shows its shape.
 */
const NOTE_RULE =
  "- Write a note for a person who opens the MR and already has the diff, the description, the plan, the pipeline and the status label in front of them. The note adds what those do not show: a verdict and the findings behind it, a check that failed or could not run, a decision and its reason. Lead with it. When there is nothing to add, one sentence is the whole note. How you got there (what you read, what you compared, which commands passed) stays in your session, which the note links to.";

const MEMORY_RULE =
  "- Group memory wiki: use `memory_read` / `memory_write` / `memory_grep` / `memory_list` (shared vs your role scope). Timeline entries are written automatically after each run.";

/** A session whose forge has no builtin wiki and that mounts no mem layer. */
const NO_MEMORY_RULE =
  "- There is no group memory here yet: no `memory_*` tools are mounted. Where a skill says to read or write memory, skip that step; this repository and its pull requests are the record.";

/**
 * The digest without its timeline, which changes after every run: the flat
 * wiki's `### Recent timeline` section (up to the next `##`/`###` heading or
 * the end), and tiered's `Recent work (oldest first):` block, which mem puts
 * last.
 */
export function withoutTimeline(text: string): string {
  return text
    .replace(/^### Recent timeline\n[\s\S]*?(?=^#{2,3} |(?![\s\S]))/m, "")
    .replace(/^Recent work \(oldest first\):\n[\s\S]*$/m, "");
}

const LAYER_MEMORY_RULE = `- Group memory wiki: your memory arrives as a message wrapped in a \`<memory>\` tag whose text starts \`You remember that:\`, and again in your instructions; the message is sent again whenever the indexes change (not the recent timeline, which the instructions keep current), and the newest \`<memory>\` message is current when the two differ. Use \`${memoryToolName("read")}\` / \`${memoryToolName("write")}\` / \`${memoryToolName("grep")}\` / \`${memoryToolName("list")}\` to read, write, grep and list the wiki (\`scope\`: \`shared\` or \`role\`; \`grep\` also takes \`both\`, and a \`pattern\`). Where a skill or a note names \`memory_read\`, \`memory_write\`, \`memory_grep\` or \`memory_list\`, call the \`${memoryToolName("")}\` tool of the same name. There is no \`memory_project_list\`: read \`shared/projects/index.md\`, the table it returned. Timeline entries are written automatically after each run.`;

/**
 * The memory layer's `ask`, when the session mounts it: a question answered
 * by a separate agent that has read the whole shared memory.
 */
const ASK_MEMORY_RULE = `- To ask the shared memory a question instead of grepping it, call \`mcp__${MEMORY_ASK_SERVER}__ask\` (\`question\`): a separate agent that has read every shared page or note answers it with citations, or says the memory does not say. It does not see your role's own pages, and it takes longer than a grep: use it when you do not know what to grep for, or when the answer spans several places.`;

const tiered = (tool: string) => `\`${memoryToolName(tool)}\``;
/**
 * The rule for mem's tiered system: notes for durable facts, a timeline for
 * finished work, instead of wiki pages. Its `startup` prompt holds tier 0's
 * notes and then the newest timeline entries (`Recent work`), which
 * `withoutTimeline` leaves out of the digest hash.
 */
const TIERED_MEMORY_RULE = `- Group memory: your memory arrives as a message wrapped in a \`<memory>\` tag whose text starts \`You remember that:\` (notes you always remember) or \`Recent work\` (the newest timeline entries), and again in your instructions; the newest \`<memory>\` message is current when the two differ. When you start a task, call ${tiered("recall")}. Before you answer from memory or write, ${tiered("grep")} for the note (\`pattern\`; it returns up to ten whole notes). Save with ${tiered("write")}: one fact or topic per note, at most 300 tokens, a one-line \`title\`, links to other notes as \`[[id]]\`, and \`hint\` \`low\` or \`high\` for how much it matters. When a note already covers it, update that note by passing its \`id\` instead of writing a duplicate; omit \`id\` only for a new note. When a note is outdated, write its replacement first, then ${tiered("supersede")} (\`old\`, \`new\`); ${tiered("forget")} a note that was wrong; ${tiered("history")} (\`pattern\`) finds outdated notes. Notes hold durable facts, not progress: when you finish a piece of work, call ${tiered("log")} (\`entry\`) with one or two sentences of what you did, with links (merge request, pipeline) and the \`[[id]]\`s of notes it touched; a merge request's status, what a run did and a daily summary go there, never in a note. ${tiered("timeline")} (\`pattern\` optional) prints past entries. Where a skill or a note names \`memory_read\` or \`memory_grep\`, call ${tiered("grep")}; for \`memory_list\` call ${tiered("recall")}; for \`memory_write\` call ${tiered("write")}. There are no wiki paths here: where a skill names a daily page such as \`daily/<date>.md\`, call ${tiered("log")} with what that page would say; for any other page, write a note with that path in its title. Agency also records each run on its own; your \`log\` entry says what the run achieved.`;

const SHARED_INSTRUCTIONS = `
## SlopKit rules
- Shell commands already run in the project checkout (\`CI_PROJECT_DIR\`); do not \`cd\` into it first.
- The checkout persists across wakes of this session and nothing updates it for you. On an MR, start each wake with \`git fetch origin\` and \`git merge --ff-only origin/<source>\` (the MR context's \`Branches\` line) before you read code, or you read the commit the last wake saw.
- Work under \`.slopkit/\` (specs, plans, notes). Keep GitLab issues/MRs in sync via tools and sync jobs.
${GLAB_MUTATION_RULE}
- To put file changes on the **current MR** branch, call \`git_push_branch\` with \`commitMessage\` + \`paths\` and omit \`branch\` — the tool resolves that MR's source branch (checkout is often detached HEAD). After \`mr_open_draft\`, pass \`branch\` (the new docs/plan branch). Document mode checks out the default branch, not a docs branch.
${MERGE_GATE_RULE}
${ASK_HUMAN_RULE}
${ANNOUNCE_RULE}
- Do not spend turns debating whether push is allowed.
- Report with \`mr_comment\`, and call \`mr_ask_human\` when you need an answer. Do not stay silent when you are blocked.
${NOTE_RULE}
- Prefer one short action loop per CI run: change files → push (if needed) → \`mr_comment\` / \`mr_set_status\` → stop. Avoid long re-planning loops.
- Right-size work: tiny changes → one \`kit::task\` (no milestone/epic fan-out). Prefer fewer MRs; each epic/task costs a full agent loop.
- Apply the \`unslop\` skill to every human-facing note and written artifact (SPEC, plans, comments).
- Status changes are a state machine: one \`mr_set_status\` call also applies draft/undraft side effects and posts the changes-requested note. Your \`status::approved\` is a signal to the tester, not a GitLab approval.
- Review/test rounds are capped at 10 since the last human answer or \`status::blocked\` (counted from MR label history). On budget exhaustion, call \`mr_ask_human\` with what keeps looping and stop; a human answer opens a fresh budget.
- \`status::blocked\` is a person's stop, not yours: agents never set it, and only a human leaves it.
- Session state (round count, notes) persists across CI invocations on the same MR via Flue \`usePersistentState\` — do not re-ask for facts already recorded.
${MEMORY_RULE}
`.trim();

/**
 * Shared rules, swapping the glab-mutation ban for the steward carve-out, the
 * merge rule for the janitor's refactor lane, and the memory rule for the
 * mem service's tools on the layer backend (the flat wiki's or the tiered
 * system's, by `system`).
 */
export function sharedInstructionsForRole(
  role?: KitRole,
  backend: MemoryBackend = "builtin",
  system: MemorySystem = "flat-wiki",
  ask = false,
  /** False when the builtin wiki is unreachable and no layer stands in. */
  memory = true,
): string {
  const layerRule = system === "tiered" ? TIERED_MEMORY_RULE : LAYER_MEMORY_RULE;
  const shared =
    backend === "layer"
      ? SHARED_INSTRUCTIONS.replace(
        MEMORY_RULE,
        ask ? `${layerRule}\n${ASK_MEMORY_RULE}` : layerRule,
      )
      : memory
        ? SHARED_INSTRUCTIONS
        : SHARED_INSTRUCTIONS.replace(MEMORY_RULE, NO_MEMORY_RULE);
  if (role === "steward") {
    return shared
      .replace(GLAB_MUTATION_RULE, STEWARD_GLAB_RULE)
      .replace(ANNOUNCE_RULE, STEWARD_ANNOUNCE_RULE);
  }
  if (role === "janitor") {
    return shared.replace(MERGE_GATE_RULE, JANITOR_MERGE_RULE);
  }
  return shared;
}

/**
 * Wakes this response's start seam saw and whose ✅ is owed at the finish seam.
 *
 * The finish seam fires once per response but the start seam fires once per
 * delivered message, and joined deliveries share the response; carrying the
 * start's own plan is what keeps ✅ on the comment its 👀 landed on. Module
 * scope is one process per session. Capped because a run can end without a
 * finish seam (a crash, a kill) and nothing else would drain the list.
 */
const owedFinishMarkers: WakeMarkerPlan[] = [];
const MAX_OWED_FINISH_MARKERS = 8;

/** Drop the owed ✅s (tests). */
export function resetWakeMarkers(): void {
  owedFinishMarkers.length = 0;
}

function oweFinishMarker(plan: WakeMarkerPlan): void {
  if (plan.skip) return;
  owedFinishMarkers.push(plan);
  if (owedFinishMarkers.length > MAX_OWED_FINISH_MARKERS)
    owedFinishMarkers.shift();
}

/** Take the owed ✅s, leaving nothing for a second would-stop to re-cast. */
function takeFinishMarkers(): WakeMarkerPlan[] {
  return owedFinishMarkers.splice(0, owedFinishMarkers.length);
}

/**
 * Cast one marker without ever failing the seam it runs in: `useAgentStart` is
 * awaited before the model's first turn and a throw from `useAgentFinish` fails
 * the submission, so a GitLab problem is logged and swallowed here even though
 * `castWakeMarker` already bounds and catches its own work.
 */
async function castTurnMarker(
  plan: WakeMarkerPlan,
  cast: (plan: WakeMarkerPlan) => Promise<WakeMarkerOutcome>,
): Promise<void> {
  try {
    await cast(plan);
  } catch (error) {
    console.log(
      wakeMarkerLine(
        plan,
        "failed",
        ` error=${redactToken(errorMessage(error), plan.token)}`,
      ),
    );
  }
}

/**
 * A string fact from the creation seed, else the environment, else "".
 *
 * The seed wins because the runtime records what the trigger carried; the
 * environment is the fallback for a render where the seed is absent or holds
 * another type. One rule, four facts.
 */
function initialString(
  initial: Record<string, unknown> | undefined,
  key: string,
  fallback: string | undefined,
): string {
  const fromSeed = initial?.[key];
  return typeof fromSeed === "string" && fromSeed ? fromSeed : (fallback ?? "");
}

/**
 * Variables of a role's own layers that its shell gets. The runtime hands them
 * to this process, and the sandbox allowlist drops every name not passed on, so
 * a variable missing here looks unset to every command the role runs.
 *
 * - `OPENROUTER_API_KEY` (rig's `openrouter` layer): `rig run <name>-demo`
 *   proofs on free models. The role's own model stays on its own provider.
 * - `HUNT_TOKEN` and `HUNT_SDK` (rig's `hunt` layer): Hunt's hosted service,
 *   which keeps runs and Scenario Videos, and the Step SDK to link.
 * - `MBX_CACHE_TOKEN` (the `rust-cache` layer), for every role: reads the Rust
 *   work that CI compiled. A project's dev environment picks it up.
 * - `GIT_CONFIG_SYSTEM` (the role's image), for every role: a git config that
 *   names the role's bot, so that `git merge` and a local commit have an author.
 * - `GITLAB_HOST` (the `agency` layer), for every role: without it `glab` talks
 *   to gitlab.com, and sends the role's token there.
 */
const LAYER_SHELL_ENV: Partial<Record<KitRole, readonly string[]>> = {
  developer: ["OPENROUTER_API_KEY"],
  tester: ["OPENROUTER_API_KEY", "HUNT_TOKEN", "HUNT_SDK"],
};
const EVERY_ROLE_SHELL_ENV = ["GITLAB_HOST", "GIT_CONFIG_SYSTEM", "MBX_CACHE_TOKEN"] as const;

/** The values of `EVERY_ROLE_SHELL_ENV` and the role's `LAYER_SHELL_ENV`; one with no value is left out, never "". */
function layerShellEnv(role: KitRole): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of [...EVERY_ROLE_SHELL_ENV, ...(LAYER_SHELL_ENV[role] ?? [])]) {
    const value = process.env[name];
    if (value) env[name] = value;
  }
  return env;
}

/**
 * Mount model, sandbox (project checkout), skills shared by every role, and
 * durable session state. Conversation identity comes from `flue run --id`
 * (stable per GitLab MR global id + role — history kept across CI runs).
 */
export function mountAgentBase(
  role: KitRole,
  options?: {
    model?: string;
    /** Injection seam for the marker write (tests); defaults to `castWakeMarker`. */
    castMarker?: (plan: WakeMarkerPlan) => Promise<WakeMarkerOutcome>;
    /** Injection seam for the merged turn context (tests). */
    readContext?: () => Record<string, unknown> | undefined;
    /** Injection seam for the mem service's startup prompt (tests). */
    fetchStartup?: typeof fetchMemoryStartup;
  },
) {
  useModel(getProjectModel({ agentModel: options?.model }));
  useSkill(unslop);

  const initial = useInitialData<Record<string, unknown> | undefined>();
  const projectRoot = process.env.CI_PROJECT_DIR || process.cwd();
  const projectId = initialString(
    initial,
    "projectId",
    process.env.CI_PROJECT_ID,
  );
  const mrIid =
    typeof initial?.mrIid === "number"
      ? initial.mrIid
      : Number(process.env.CI_MERGE_REQUEST_IID || "0");
  const commitSha = initialString(
    initial,
    "commitSha",
    process.env.KIT_COMMIT_SHA,
  );
  // The layer's `contextEnv` resolves before the trigger context arrives, so
  // these two are empty in `process.env` while the session context carries
  // them (see `timelineEnv`).
  const projectPath = initialString(
    initial,
    "projectPath",
    process.env.CI_PROJECT_PATH,
  );
  const namespace = initialString(
    initial,
    "namespace",
    process.env.CI_PROJECT_NAMESPACE,
  );
  useSandbox(
    sessionShell({
      // Prefer the child checkout when agency sources are copied elsewhere.
      cwd: projectRoot,
      env: {
        GITLAB_TOKEN: gitlabToken(process.env),
        CI_PROJECT_ID: projectId,
        CI_MERGE_REQUEST_IID: mrIid > 0 ? String(mrIid) : "",
        KIT_COMMIT_SHA: commitSha,
        CI_PROJECT_PATH: process.env.CI_PROJECT_PATH || "",
        CI_PROJECT_NAMESPACE: process.env.CI_PROJECT_NAMESPACE || "",
        KIT_MEMORY_GROUP: process.env.KIT_MEMORY_GROUP || "",
        FLUE_MODEL: process.env.FLUE_MODEL || "",
        FLUE_DATABASE_URL:
          process.env.FLUE_DATABASE_URL || process.env.DATABASE_URL || "",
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
        ...layerShellEnv(role),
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

  const castMarker = options?.castMarker ?? castWakeMarker;
  const readContext = options?.readContext ?? readSessionContext;
  // The runtime rewrites the merged session context before every turn; the
  // creation seed is the fallback for a render that cannot read it.
  const turnContext = (): Record<string, unknown> | undefined =>
    readContext() ?? initial;

  // Rig's memory layer's mem service, when this session was created on
  // the layer backend (`KIT_MEMORY_BACKEND`). Its tools replace the built-in
  // `memory_*` (`createToolsForRole`), and its `startup` prompt, fetched at
  // every wake, replaces the built-in digest. `optional`: a mem service that
  // does not answer costs this submission its memory tools, not the run.
  const memoryLayer = memoryLayerFromEnv();
  const memoryBackend: MemoryBackend = memoryLayer ? "layer" : "builtin";
  // flat-wiki or tiered (`KIT_MEMORY_SYSTEM` at create); the timeline below
  // writes the flat wiki either way.
  const memorySystem: MemorySystem = memoryLayer?.system ?? "flat-wiki";
  const memoryCaller: MemoryCaller = {
    session: memorySessionKey({ projectId, mrIid, role }),
    role,
  };
  if (memoryLayer) {
    useMcpConnection({
      name: MEMORY_SERVER,
      url: memoryLayer.url,
      // The indexer's write is agency's checked tool under the same name; raw
      // mem `write` must not sit beside it.
      tools: role === "indexer"
        ? [...INDEXER_MEMORY_TOOLS]
        : memoryLayer.tools,
      fetch: memoryFetch(memoryCaller),
      // mem pulls before every call and commits and pushes after it, under
      // its store lock; each git step has a 30 s deadline and a push may retry
      // three times, so allow for that.
      timeoutMs: 120_000,
      optional: true,
    });
    // The layer's `ask`: a shared memory-ask session answers. The first ask of
    // a refresh window starts that session and loads the memory into it, so
    // allow for a session start; the service gives up after its own timeout
    // (MEM_ASK_TIMEOUT_MS, 600 s) and answers with an error.
    if (memoryLayer.askUrl) {
      useMcpConnection({
        name: MEMORY_ASK_SERVER,
        url: memoryLayer.askUrl,
        tools: [...MEMORY_ASK_TOOLS],
        timeoutMs: 620_000,
        optional: true,
      });
    }
  }
  // Rig's ask layer: a shared oracle that has read the products' docs. The
  // first question after a quiet hour starts it and loads the docs into it.
  const askUrl = askUrlFromEnv();
  if (askUrl) {
    useMcpConnection({
      name: ASK_SERVER,
      url: askUrl,
      tools: [...ASK_TOOLS],
      fetch: askFetch(role),
      timeoutMs: 620_000,
      optional: true,
    });
  }
  // Hash of the last digest sent to the model in this session.
  const [memoryDigestHash, setMemoryDigestHash] = usePersistentState(
    "memoryDigestHash",
    "",
  );
  // The first digest text posted to this session, frozen: the instructions
  // render it on every later call, and the provider caches the conversation by
  // its exact prefix, so it never changes once posted. A later digest whose
  // indexes changed reaches the model as an appended message instead.
  const [memoryDigest, setMemoryDigest] = usePersistentState(
    "memoryDigest",
    "",
  );
  const fetchStartup = options?.fetchStartup ?? fetchMemoryStartup;

  useAgentStart(async (ctx) => {
    setRound((previous) => previous + 1);
    setStartNotePosted(false);
    if (!bootstrapped) {
      setNotes((previous) => [
        ...previous,
        `session start project=${projectId} mr=${mrIid} role=${role}`,
      ]);
      setBootstrapped(true);
    }
    // 👀 is cast without the run waiting on it: this seam is awaited before
    // the model's first turn, so a slow GitLab must not be in its path.
    const context = turnContext();
    oweFinishMarker(
      wakeMarkerPlanFromTurn({ moment: "finish", role, context }),
    );
    void castTurnMarker(
      wakeMarkerPlanFromTurn({ moment: "start", role, context }),
      castMarker,
    );
    if (memoryLayer) {
      // mem logs this wake's reads under the round it becomes.
      setMemoryTurn(round + 1);
      // Flue renders the instructions before this seam runs and a start hook
      // does not re-render them for the first model call, so a changed digest
      // is also sent as a message, which is in the conversation before turn
      // one. The text is persisted too, and `agentInstructions` renders it from
      // the next render on, so compaction cannot lose it. `ctx.append` moves
      // Flue's `useDelivery()` cursor onto this signal (conversation-stream-store
      // :1515-1521); no agency role reads `useDelivery()`. `memory` is a
      // framework-reserved signal type (dispatch :18-28), hence `agency_memory`.
      const text = await fetchStartup(memoryLayer, memoryCaller, {
        signal: ctx.signal,
        // The first wake clones the whole history, pulls and pushes first.
        timeoutMs: 60_000,
      });
      if (text) {
        // Agency appends the role timeline after every run, so the digest's
        // timeline changes on almost every wake. Only the indexes decide
        // whether the model is told again.
        const hash = createHash("sha256")
          .update(withoutTimeline(text))
          .digest("hex");
        if (hash !== memoryDigestHash) {
          ctx.append({
            kind: "signal",
            type: "agency_memory",
            tagName: "memory",
            body: text,
          });
          setMemoryDigestHash(hash);
          if (!memoryDigest) setMemoryDigest(text);
        }
      }
    } else if (!memoryDigest) {
      // The built-in digest is read from the checkout at every render, and
      // the checkout changes under a running session; freeze the first one.
      const peeked = peekMemoryDigest(role);
      if (peeked) setMemoryDigest(peeked);
    }
  });

  // The role timeline the session digest reads is written here, once per run
  // and never at the cost of the run: the hook fires at every would-stop and
  // `recordRunTimeline` swallows a failed wiki push (SPEC
  // steward-session-tooling item 2). The ✅s are awaited here because this
  // seam already awaits, and they are taken before the await so a second
  // would-stop (or a re-run) attempts nothing.
  useAgentFinish(async () => {
    await Promise.all(
      takeFinishMarkers().map((plan) => castTurnMarker(plan, castMarker)),
    );
    await recordRunTimeline({
      role,
      commitSha,
      env: timelineEnv({ projectPath, namespace, projectRoot }),
    });
  });

  return {
    initial,
    projectId,
    projectPath,
    mrIid,
    commitSha,
    round,
    notes,
    setNotes,
    role,
    memoryBackend,
    memorySystem,
    memoryDigest,
    // Rides the render, so two announce calls in one model response still
    // post one note; the persisted flag reaches the renders after this one.
    startNoteLatch: createStartNoteLatch(startNotePosted, () =>
      setStartNotePosted(true),
    ),
  };
}

/**
 * Mount an MR role: base mounting plus the tools allowed by its ACL.
 * Behavior for existing MR roles is unchanged.
 */
export function mountAgentRuntime(
  role: AgentRole,
  options?: { model?: string },
) {
  const base = mountAgentBase(role, options);
  const ctx = toolContextFromEnv(role, {
    projectId: base.projectId,
    mrIid: base.mrIid,
    ...(base.commitSha ? { commitSha: base.commitSha } : {}),
    runDate: initialString(base.initial, "date", undefined),
  });
  for (const tool of createToolsForRole(role, ctx, {
    startNoteLatch: base.startNoteLatch,
  })) {
    useTool(tool);
  }
  useFeedbackSkill();
  return base;
}

/**
 * Mounts `slopkit-feedback` (`layers/slopkit-feedback`) only when the session
 * carries a Mob key, which the relay forwards only to projects that opted in
 * (`feedbackCreateEnv`). Every other session never sees the skill.
 */
export function useFeedbackSkill(env: NodeJS.ProcessEnv = process.env): boolean {
  if (!feedbackEnabled(env)) return false;
  useLayerSkill("slopkit-feedback");
  return true;
}

// The context builder lives in the Flue-free `src/tools/context.ts` so the
// OpenCode adapters can import it without pulling `@flue/runtime` in. Re-export
// keeps every existing importer unchanged.
export { toolContextFromEnv };

/**
 * A role's system instructions. Flue re-renders them before every model call,
 * and the provider caches a conversation by its exact prefix, so this text must
 * not change between calls or wakes: one changed byte makes the next call read
 * the whole history uncached (2026-12: half of all uncached input). Nothing
 * per-wake goes here; the wake's own message carries it, and the memory digest
 * is the one first posted to the session.
 */
export function agentInstructions(
  roleBlurb: string,
  session?: {
    role?: KitRole;
    /** The project this session works on, when it is known at mount time. */
    projectPath?: string;
    /** The session's memory (`mountAgentBase`); builtin when absent. */
    memoryBackend?: MemoryBackend;
    /** The layer's memory system (`mountAgentBase`); flat-wiki when absent. */
    memorySystem?: MemorySystem;
    /** The mem digest last sent to the model (layer only). */
    memoryDigest?: string;
  },
): string {
  const role = session?.role;
  const backend = session?.memoryBackend ?? "builtin";
  const forge = forgeKindFromEnv();
  // `createToolsForRole` mounts the builtin tools on the same condition.
  const memory = backend === "layer" || builtinMemoryOnForge(forge);
  const digest =
    backend === "layer"
      ? (session?.memoryDigest ?? "")
      : role && memory
        ? (session?.memoryDigest || peekMemoryDigest(role))
        : "";
  const system = backend === "layer"
    ? (session?.memorySystem ?? "flat-wiki")
    : "flat-wiki";
  const digestBlock = digest ? `\n\n${digest}` : "";
  // The project's knowledge base is a flat-wiki page, which a tiered session's
  // tools cannot read, so the brief does not send it there.
  const knowledgeBlock = system === "tiered" || !memory
    ? ""
    : projectKnowledgeBlock(session?.projectPath ?? "", role);
  const knowledge = knowledgeBlock ? `\n\n${knowledgeBlock}` : "";
  const feedback = feedbackEnabled() ? `\n\n${FEEDBACK_INSTRUCTION}` : "";
  const askDocs = askUrlFromEnv() ? `\n\n${ASK_INSTRUCTION}` : "";
  // Memory's `ask` is mounted with the layer when it serves it and the session holds a token.
  const ask = backend === "layer" && Boolean(memoryLayerFromEnv()?.askUrl);
  return forgeText(
    `${roleBlurb}\n\n${sharedInstructionsForRole(role, backend, system, ask, memory)}${askDocs}${feedback}${knowledge}${digestBlock}`,
    forge,
  );
}
