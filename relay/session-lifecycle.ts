/**
 * The relay's session lifecycle: create-or-join, the conversation create paths,
 * resume, create recovery and the wipe.
 *
 * The dispatcher keeps what a session is created *with* — its name, agent,
 * clone, create-time context and env — because those read the process
 * environment and belong to the naming and create-time env rules. This module
 * owns what the runtime does with a create request: it makes the call, folds in
 * Rig's duplicate-name race, wakes a parked session on its home, decides what a
 * create that never becomes ready means, and deletes an MR's sessions.
 *
 * Imports point one way: nothing here imports `./dispatch`. The log sink, the
 * `promptMeta` formatter, the failure poster and the observability handle arrive
 * as inputs under the names the dispatcher already uses, so every `relay:` line
 * below is the one that used to be written there, character for character. The
 * poster owns the once-per-wake registry and the ❌, so this module keeps no
 * "already noted" state and casts no marker; the name a create is recovered
 * under is the name it was created with, never one derived here.
 */
import type { RuntimeSession } from "@slopkit/runtime-client";
import { errorMessage } from "../src/errors.ts";
import {
  agencySessionPrefix,
  isResumableStatus,
} from "../src/runtime/session.ts";
import type { AgentWork } from "../src/relay/types.ts";

/** Statuses a create cannot be resumed from: there is nothing left to wake. */
const FAILED_STATUSES = new Set(["failed", "stopped", "suspended"]);

/**
 * The create request the relay sends, matching the runtime contract.
 *
 * Narrower than the supervisor API's own create input (which may omit the
 * name): every create this module makes is for a session name the caller
 * already resolved, so a nameless create here would be a bug rather than a
 * shape.
 */
export type SessionCreateRequest = {
  name: string;
  agent: string;
  backend?: "nix" | "firecracker";
  work?: { prompt?: string; context?: unknown };
  workdir?:
    | { kind: "clone"; url: string; ref?: string }
    | { kind: "host"; path: string }
    | { kind: "persistent"; name: string };
  env?: Record<string, string>;
};

/**
 * The runtime calls this module makes.
 *
 * A subset of the relay's `RuntimeApi`, declared here so the module reads the
 * calls it owns without importing the dispatcher; a client that satisfies
 * `RuntimeApi` satisfies this by construction.
 */
export type SessionClient = {
  getByName: (name: string) => Promise<RuntimeSession | null>;
  create: (input: SessionCreateRequest) => Promise<RuntimeSession>;
  prompt: (session: RuntimeSession, prompt: string) => Promise<unknown>;
  /** Wake a parked session (`idle` / `archived` / `stopped`) on its home. */
  resume: (id: string) => Promise<RuntimeSession>;
  delete: (id: string) => Promise<void>;
  list: () => Promise<RuntimeSession[]>;
};

/** What one dispatch resolved, as the relay's event ring records it. */
export type SessionOutcome = {
  action: "create" | "prompt";
  sessionName?: string;
  sessionId?: string;
  detail?: string;
  ok?: boolean;
};

export type SessionLifecycleDeps = {
  client: SessionClient;
  /** The relay's log sink, so this module keeps no second copy of `relay:`. */
  relayLog: (message: string) => void;
  /** The relay's one `promptMeta` formatter: prompt bytes plus a preview. */
  promptMeta: (prompt: string) => string;
  /**
   * Report an undelivered wake through the dispatcher's poster for *this*
   * wake. The poster decides whether the wake owes the MR a note, holds the
   * at-most-once registry, redacts runtime text and casts the ❌ — all of which
   * stay its own, so a recovery that reports twice in one wake notes once.
   *
   * The dispatched-at stamp is the poster's to keep: this module never stamped
   * the wake, and keying one here would be a second decision about which wake
   * is being reported.
   */
  notifyFailure?: (
    detail: string,
    opts?: { undelivered?: boolean },
  ) => Promise<void>;
  /** Record one dispatch outcome; absent in a test that does not read events. */
  record?: (outcome: SessionOutcome) => void;
  /** Default: fire-and-forget. Tests can hold the recovery and run it later. */
  scheduleRecover?: (task: () => Promise<void>) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  createReadyTimeoutMs?: number;
  createReadyIntervalMs?: number;
};

/**
 * How long a create may stay `creating` before it is treated as stuck.
 *
 * One home for both readers of that budget: the recovery ladder below, and the
 * silence verdict, which cannot call a create silent until it has outlived the
 * same window (a create still trying is not a wake with nothing to say).
 */
export const CREATE_READY_TIMEOUT_MS = 90_000;
export const CREATE_READY_INTERVAL_MS = 2_000;

/**
 * Wake a parked session (`stopped` / `suspended` / `archived`) on its existing
 * home before a mention prompt. The harness transcript lives in that home, so
 * resuming continues the same conversation; recreating the session would drop
 * it. A resume failure is logged and the caller prompts the parked session
 * anyway, so the original error is what surfaces.
 */
export async function resumeIfParked(
  work: AgentWork,
  session: RuntimeSession,
  deps: Pick<SessionLifecycleDeps, "client" | "relayLog">,
): Promise<RuntimeSession> {
  const { relayLog } = deps;
  if (!isResumableStatus(session.status)) return session;
  relayLog(
    `dispatch resume name=${session.name ?? session.id} id=${session.id} ` +
      `status=${session.status} role=${work.role}`,
  );
  try {
    return await deps.client.resume(session.id);
  } catch (error) {
    const message = errorMessage(error);
    console.error(
      `relay: resume failed name=${session.name ?? session.id} id=${session.id}: ${message}`,
    );
    return session;
  }
}

/**
 * Create the session the caller looked up, folding the runtime's duplicate-name
 * race in.
 *
 * `name` is the caller's resolution, and it is the only name here: the create
 * request carries no name of its own, so the session this module creates cannot
 * be a different one from the session it found. `logSuffix` names the role on
 * the accepted line; the rest of the handling is the same for every
 * conversation-scoped role.
 */
export async function createOrJoinSession(
  work: AgentWork,
  name: string,
  request: Omit<SessionCreateRequest, "name">,
  opts: {
    prompt: string;
    logSuffix: string;
    /** Runs before a session that already exists is prompted (a fresh control token). */
    beforePrompt?: (session: RuntimeSession) => Promise<unknown>;
  },
  deps: SessionLifecycleDeps,
): Promise<RuntimeSession> {
  const { relayLog } = deps;
  const { prompt, logSuffix: acceptedSuffix } = opts;
  try {
    const created = await deps.client.create({ ...request, name });
    relayLog(
      `create accepted name=${name} id=${created.id} status=${created.status}${acceptedSuffix}`,
    );
    return created;
  } catch (error) {
    const message = errorMessage(error);
    if (/session name already exists/i.test(message)) {
      const existing = await deps.client.getByName(name);
      if (existing) {
        if (existing.status === "creating") {
          relayLog(
            `create raced name=${name} → skip prompt id=${existing.id} (still creating)`,
          );
          return existing;
        }
        relayLog(
          `create raced name=${name} → prompt id=${existing.id} status=${existing.status}`,
        );
        const session = await resumeIfParked(work, existing, deps);
        await opts.beforePrompt?.(session);
        await deps.client.prompt(session, prompt);
        return session;
      }
      // Taken, yet not this caller's to see: a session made before the role
      // had its own token (as the runtime's operator), or another tenant's.
      console.error(
        `relay: create failed name=${name}: the name is taken by a session ` +
          "this token cannot reach; list it with " +
          "`node scripts/stale-agency-sessions.ts` and delete it with `--delete`",
      );
      throw error;
    }
    console.error(`relay: create failed name=${name}: ${message}`);
    throw error;
  }
}

/**
 * A conversation-scoped role's create path, as the module reads it.
 *
 * The caller owns every part that reads the environment — the name, the agent,
 * the clone, the create-time context and env — because those are the naming and
 * env rules this module must not re-implement. `createSession` is the whole
 * create, askable twice: the recovery ladder deletes a session that failed and
 * asks again.
 */
export type ConversationRoleSpec = {
  /** The session's name, resolved by the caller. */
  name: string;
  /** Create this role's session; called again for a recreate. */
  createSession: () => Promise<RuntimeSession>;
  /**
   * Runs before an existing session is prompted with a mention: the operator
   * hands it a fresh control token there (`refreshOperatorControlToken`).
   */
  beforePrompt?: (session: RuntimeSession) => Promise<unknown>;
  /** The prompt that joins an existing session for this role. */
  mentionPrompt: (prompt: string) => string;
  /** The log suffix that names the role, `""` for the steward. */
  logSuffix: string;
};

/**
 * Bring a create that never became ready to one of three ends.
 *
 * Polls the session until it leaves `creating`: a create still `creating` when
 * the ready budget runs out is reported and left alone (deleting it would throw
 * away a session that may still land), a create that turned `failed` is deleted
 * and recreated once, and one that is running is left alone. A parked status
 * keeps its home and is resumed instead of recreated.
 *
 * Scheduled, not awaited: the dispatch returns after its first create, so the
 * webhook never holds the connection for the ready budget.
 */
async function recoverIfCreateFails(
  role: ConversationRoleSpec,
  prompt: string,
  deps: SessionLifecycleDeps,
  created: RuntimeSession,
): Promise<void> {
  const { relayLog } = deps;
  const name = created.name ?? role.name;
  const sleep = deps.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = deps.now ?? Date.now;
  const timeoutMs = deps.createReadyTimeoutMs ?? CREATE_READY_TIMEOUT_MS;
  const intervalMs = deps.createReadyIntervalMs ?? CREATE_READY_INTERVAL_MS;
  const start = now();
  let session = created;
  for (;;) {
    const latest = await deps.client.getByName(name);
    if (latest) session = latest;
    if (session.status !== "creating") break;
    if (now() - start >= timeoutMs) {
      relayLog(
        `create recover timeout name=${name} id=${session.id} still=creating`,
      );
      // ❌ belongs here: the session never came up, so no run could cast 👀.
      // Today only the conversation roles take the create path and their
      // predicate refuses the note (and this marker with it) first, so the
      // flag is the invariant written down for whoever needs it next.
      await deps.notifyFailure?.("Flue service ready timeout", {
        undelivered: true,
      });
      return;
    }
    await sleep(intervalMs);
  }
  if (!FAILED_STATUSES.has(session.status)) return;
  const extra = "error" in session && typeof session.error === "string"
    ? ` error=${session.error}`
    : "";
  // A parked session keeps its home: resume it rather than delete and recreate.
  if (isResumableStatus(session.status)) {
    relayLog(
      `create recover resume name=${name} id=${session.id} ` +
        `status=${session.status}${extra}`,
    );
    try {
      const resumed = await deps.client.resume(session.id);
      await deps.client.prompt(resumed, prompt);
      return;
    } catch (error) {
      const message = errorMessage(error);
      relayLog(
        `create recover resume failed name=${name} id=${session.id}: ${message}`,
      );
      // Fall through to recreate.
    }
  }
  relayLog(
    `create recover recreate name=${name} id=${session.id} ` +
      `status=${session.status}${extra}`,
  );
  try {
    await deps.client.delete(session.id);
    await role.createSession();
  } catch (error) {
    const message = errorMessage(error);
    await deps.notifyFailure?.(message, { undelivered: true });
    throw error;
  }
}

/**
 * The create-or-prompt flow the three conversation-scoped roles share.
 *
 * Neither role can use the trigger path: a create carries create-time env, and
 * there is no MR session to clone for. The relay looks the session up, creates
 * it when missing (scheduling the stuck-create recovery), and otherwise wakes
 * the parked session on its home first — a re-mention continues the same
 * conversation instead of failing the prompt and recreating. A prompt that
 * fails on a dead session is the one case that deletes and recreates.
 *
 * Only the session's own shape and its mention prompt differ, so they arrive as
 * `role`; the order and the failure handling are written once.
 */
export async function dispatchConversationSession(
  work: AgentWork,
  prompt: string,
  role: ConversationRoleSpec,
  deps: SessionLifecycleDeps,
): Promise<{ id: string; action: "create" | "prompt" }> {
  const { relayLog, promptMeta } = deps;
  const name = role.name;
  const existing = await deps.client.getByName(name);
  relayLog(
    `dispatch lookup name=${name} existing=${
      existing ? `id=${existing.id} status=${existing.status}` : "none"
    }${role.logSuffix}`,
  );
  if (!existing) {
    const created = await role.createSession();
    relayLog(
      `dispatch done action=create name=${name} id=${created.id} ` +
        `status=${created.status}${role.logSuffix}`,
    );
    deps.record?.({
      action: "create",
      sessionName: name,
      sessionId: created.id,
      detail: `status=${created.status}`,
      ok: true,
    });
    if (created.status === "creating" || FAILED_STATUSES.has(created.status)) {
      const schedule = deps.scheduleRecover ?? ((task) => {
        void task();
      });
      schedule(() =>
        recoverIfCreateFails(role, prompt, deps, created).catch((error) => {
          const message = errorMessage(error);
          console.error(
            `relay: create recover failed name=${name} id=${created.id}: ${message}`,
          );
        })
      );
    }
    return { id: created.id, action: "create" };
  }
  const session = await resumeIfParked(work, existing, deps);
  const mentionPrompt = role.mentionPrompt(prompt);
  relayLog(
    `dispatch ${work.role} mention prompt name=${name} id=${session.id} ` +
      `mr=!${work.mrIid} ${promptMeta(mentionPrompt)}`,
  );
  try {
    await role.beforePrompt?.(session);
    await deps.client.prompt(session, mentionPrompt);
  } catch (error) {
    const message = errorMessage(error);
    if (FAILED_STATUSES.has(session.status)) {
      relayLog(
        `dispatch recreate name=${name} prompt failed on ${session.status} ` +
          `id=${session.id}: ${message}`,
      );
      await deps.client.delete(session.id);
      const created = await role.createSession();
      relayLog(
        `dispatch done action=create name=${name} id=${created.id} ` +
          `status=${created.status} (recreated)`,
      );
      deps.record?.({
        action: "create",
        sessionName: name,
        sessionId: created.id,
        detail: `recreated after prompt fail status=${created.status}`,
        ok: true,
      });
      return { id: created.id, action: "create" };
    }
    console.error(
      `relay: prompt failed name=${name} id=${session.id}: ${message}`,
    );
    deps.record?.({
      action: "prompt",
      sessionName: name,
      sessionId: session.id,
      detail: message,
      ok: false,
    });
    throw error;
  }
  relayLog(
    `dispatch done action=prompt name=${name} id=${session.id}${role.logSuffix}`,
  );
  deps.record?.({
    action: "prompt",
    sessionName: name,
    sessionId: session.id,
    ok: true,
  });
  return { id: session.id, action: "prompt" };
}

/**
 * Delete every session this MR owns, keeping one role when asked.
 *
 * The name carries the MR, so the prefix is the whole membership rule; a
 * session whose name does not start with it belongs to another MR and survives.
 */
export async function wipeMrSessions(
  deps: Pick<SessionLifecycleDeps, "client" | "relayLog">,
  projectId: string,
  mrIid: number,
  opts?: { exceptRole?: string },
): Promise<number> {
  const { relayLog } = deps;
  const prefix = agencySessionPrefix(projectId, mrIid);
  const keep = opts?.exceptRole ? `${prefix}${opts.exceptRole}` : null;
  const sessions = await deps.client.list();
  const matches = sessions.filter((s) => {
    const name = s.name ?? "";
    return name.startsWith(prefix) && (keep === null || !name.startsWith(keep));
  });
  relayLog(
    `wipe begin project=${projectId} mr=!${mrIid} prefix=${prefix} ` +
      `matches=${matches.map((s) => s.name ?? s.id).join(",") || "(none)"}`,
  );
  for (const session of matches) {
    await deps.client.delete(session.id);
    relayLog(`wipe deleted id=${session.id} name=${session.name ?? ""}`);
  }
  return matches.length;
}
