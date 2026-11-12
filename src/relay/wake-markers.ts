/**
 * A wake's three markers, and the one implementation that casts them.
 *
 * 👀 and ✅ come from the run hooks inside the session; ❌ comes from the relay
 * when a wake never reached a run. Both casters go through `castWakeMarker`, so
 * the target rule, the emoji names, the read-before-cast rule and the
 * never-throw rule cannot drift apart. This module is the only place that knows
 * a marker name or an award path.
 *
 * The plan, its boundaries and the proofs live in
 * `.slopkit/plans/tasks/wake-markers-three/plan.md`.
 */
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { identityForRole } from "../agents/identities.ts";
import {
  createGitLabClient,
  type GitLabAward,
} from "../gitlab/client.ts";
import { gitlabApiUrl } from "../gitlab/env.ts";
import type { AgentWork } from "./types.ts";
import { WAKE_EXPECTS_REPLY_KEY, wakeExpectsReply } from "./wake-delivery.ts";

/** The three markers, named by the moment they mean. */
export const WAKE_MARKERS = {
  start: "eyes",
  finish: "white_check_mark",
  failed: "x",
} as const;

export type WakeMarkerMoment = keyof typeof WAKE_MARKERS;
export type WakeMarkerName = (typeof WAKE_MARKERS)[WakeMarkerMoment];

/** Where a marker goes: the comment that carried the wake, or the MR. */
export type MarkerTarget =
  | { kind: "comment"; noteId: number }
  | { kind: "merge_request" };

/** The target in the log's terms — a comment is named by its note id. */
export function markerTargetLabel(target: MarkerTarget | null): string {
  if (!target) return "none";
  return target.kind === "comment" ? `comment:${target.noteId}` : "merge_request";
}

/**
 * The account a marker is cast as: the role's own `kit-<role>` identity, the one
 * whose PAT the plan carries.
 *
 * Both the write and the read are scoped to it. GitLab awards are per user, so
 * another role's ✅ on the same comment says nothing about this role's wake —
 * and a person's 👀 or ✔️ says nothing at all. Reading the target's awards
 * without this filter would let whichever role finished first silence every
 * other role on that comment, and every role on an MR for the MR's life.
 */
export function markerUsername(role: string): string {
  return identityForRole(role)?.username ?? `kit-${role}`;
}

/** Why a plan casts nothing. A closed set, so the log line stays readable. */
export type MarkerSkipReason =
  | "wake-expects-no-reply"
  | "no-mr-context"
  | "no-project"
  | "no-role-token";

/**
 * One marker cast, resolved from the wake that owes it and the credential that
 * may cast it. Pure data: no client, no environment, nothing secret but the
 * token it carries (which is never logged).
 */
export type WakeMarkerPlan = {
  moment: WakeMarkerMoment;
  role: string;
  projectId: string;
  mrIid: number;
  target: MarkerTarget | null;
  token: string;
  apiUrl: string;
  /** Set when nothing may be cast; absent means "cast it". */
  skip?: MarkerSkipReason;
};

/**
 * The wake's target and whether anyone may mark it.
 *
 * `expectsReply` defaults to the existing predicate (`wakeExpectsReply`), so the
 * marker decision reuses the one list that already excludes the split fan-out,
 * the documenter's push run, the wipe and the conversation roles. Every caller
 * passes the wake's own note id — never a setting.
 */
export function resolveWakeMarkerPlan(input: {
  moment: WakeMarkerMoment;
  role: string;
  mode?: string;
  projectId?: string;
  mrIid?: number;
  noteId?: number | null;
  expectsReply?: boolean;
  token: string;
  apiUrl: string;
}): WakeMarkerPlan {
  const asInt = (value: number | null | undefined): number | null =>
    typeof value === "number" && Number.isFinite(value)
      ? Math.trunc(value)
      : null;
  const mrIid = asInt(input.mrIid) ?? 0;
  const noteId = asInt(input.noteId);
  const target: MarkerTarget | null = mrIid > 0
    ? noteId != null
      ? { kind: "comment", noteId }
      : { kind: "merge_request" }
    : null;
  const token = (input.token || "").trim();
  const base: WakeMarkerPlan = {
    moment: input.moment,
    role: input.role,
    projectId: (input.projectId || "").trim(),
    mrIid,
    target,
    token,
    apiUrl: input.apiUrl,
  };
  const expectsReply = input.expectsReply ??
    wakeExpectsReply({ role: input.role, mode: input.mode });
  if (!expectsReply) return { ...base, skip: "wake-expects-no-reply" };
  if (!target) return { ...base, skip: "no-mr-context" };
  // A project id is what the award path is addressed to; without one there is
  // no target to write, whatever the MR says.
  if (!base.projectId) return { ...base, skip: "no-project" };
  if (!token) return { ...base, skip: "no-role-token" };
  return base;
}

/**
 * The merged session context the runtime rewrites before every turn
 * (`~/context.json`). It is the per-turn channel: `useInitialData()` is the
 * creation seed and stays at the session's first wake for its whole life, so a
 * second mention on one MR would otherwise mark the first comment again.
 *
 * A missing or malformed file is not an error — the session still runs, and the
 * caller falls back to the creation data.
 */
export function readSessionContext(
  opts: { home?: string } = {},
): Record<string, unknown> | undefined {
  const home = opts.home ?? homedir();
  try {
    const parsed = JSON.parse(
      readFileSync(join(home, "context.json"), "utf8"),
    ) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A run hook's plan, off the turn's data plus the session environment.
 *
 * The project id prefers `CI_PROJECT_ID` — what the sandbox and the tools
 * actually carry — and reads the context only as a fallback, because the
 * payload's copy is a number the base mount would ignore. The token is
 * `GITLAB_TOKEN`, this session's own role PAT: the group token the memory wiki
 * falls back to would cast a marker as somebody else.
 */
export function wakeMarkerPlanFromTurn(input: {
  moment: WakeMarkerMoment;
  role: string;
  /** The turn's merged context, or the creation seed when it is unreadable. */
  context?: Record<string, unknown>;
  env?: NodeJS.ProcessEnv;
}): WakeMarkerPlan {
  const env = input.env ?? process.env;
  const data = input.context ?? {};
  const payloadProjectId = typeof data.projectId === "string" ||
      typeof data.projectId === "number"
    ? String(data.projectId)
    : "";
  const contextMrIid = typeof data.mrIid === "number" ? data.mrIid : undefined;
  const envMrIid = Number((env.CI_MERGE_REQUEST_IID || "").trim());
  const noteId = typeof data.noteId === "number" ? data.noteId : null;
  const replyFlag = data[WAKE_EXPECTS_REPLY_KEY];
  const expectsReply = typeof replyFlag === "boolean" ? replyFlag : undefined;
  return resolveWakeMarkerPlan({
    moment: input.moment,
    role: input.role,
    // The context's `mode` is the only hint a session has about a wake it is
    // not allowed to answer; absence is fine, `wakeExpectsReply` defaults to yes.
    ...(typeof data.mode === "string" ? { mode: data.mode } : {}),
    projectId: (env.CI_PROJECT_ID || "").trim() || payloadProjectId,
    mrIid: contextMrIid ?? (Number.isFinite(envMrIid) ? envMrIid : 0),
    noteId,
    ...(expectsReply !== undefined ? { expectsReply } : {}),
    token: (env.GITLAB_TOKEN || "").trim(),
    apiUrl: gitlabApiUrl(env),
  });
}

/** The relay's own role PAT, and never the fallbacks its failure note may use. */
export function relayRoleToken(
  role: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  return (env[`KIT_TOKEN_${role.toUpperCase()}`] || "").trim();
}

/**
 * The relay's ❌ plan for a wake it could not deliver.
 *
 * Only the call sites where the wake reached no run may ask for this: a
 * dispatch that threw, a create that never became ready, a prompt the runtime
 * refused. The silent-wake and still-working paths are reached after delivery
 * and must not cast.
 */
export function failureMarkerPlan(input: {
  work: AgentWork;
  env?: NodeJS.ProcessEnv;
}): WakeMarkerPlan {
  const env = input.env ?? process.env;
  const work = input.work;
  return resolveWakeMarkerPlan({
    moment: "failed",
    role: work.role,
    ...(work.mode ? { mode: work.mode } : {}),
    projectId: work.projectId,
    mrIid: work.mrIid,
    noteId: work.noteId ?? null,
    token: relayRoleToken(work.role, env),
    apiUrl: gitlabApiUrl(env),
  });
}

/** The two award calls the caster needs; the real client satisfies it. */
export type WakeMarkerClient = {
  listAwardEmoji: (
    input: { mrIid: number; noteId?: number },
  ) => Promise<GitLabAward[]>;
  awardEmoji: (
    input: { mrIid: number; name: string; noteId?: number },
  ) => Promise<{ duplicate: boolean }>;
};

export type WakeMarkerOutcome =
  | "cast"
  | "already-present"
  | "skipped"
  | "failed";

export type CastWakeMarkerOptions = {
  /** Injection seam: a fake GitLab in tests. */
  client?: WakeMarkerClient;
  /** The bound every cast honours. */
  timeoutMs?: number;
  log?: (line: string) => void;
};

/** A slow GitLab must cost the run no more than this. */
export const WAKE_MARKER_TIMEOUT_MS = 4_000;

const TIMED_OUT = Symbol("wake-marker-timeout");

/**
 * Run `task`, giving up after `ms`. The losing promise keeps its own handlers,
 * so a late settlement resolves nothing and raises nothing.
 */
async function bounded<T>(
  task: () => Promise<T>,
  ms: number,
): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), ms);
  });
  try {
    return await Promise.race([task(), timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Strip a credential from an error string before it becomes a log line: the
 * token whole, its first eight characters on their own, and the value of any
 * auth header that survived. The client's errors carry a status and a response
 * body, never a request header, so this is the last guard rather than the only
 * one.
 */
export function redactToken(message: string, token: string): string {
  let out = message;
  if (token) {
    out = out.split(token).join("[redacted]");
    const prefix = token.slice(0, 8);
    if (prefix.length >= 8) out = out.split(prefix).join("[redacted]");
  }
  return out.replace(
    /\b(PRIVATE-TOKEN|Authorization)\s*:\s*(?:Bearer\s+)?\S+/gi,
    "$1: [redacted]",
  );
}

/**
 * The one line a marker decision writes: the role, the target (a comment is
 * named by its note id), the marker and what happened. Both casters log through
 * this, so a run hook and the relay report one shape; nothing secret is in it.
 */
export function wakeMarkerLine(
  plan: Pick<WakeMarkerPlan, "role" | "moment" | "target">,
  outcome: WakeMarkerOutcome,
  extra = "",
): string {
  return `wake-marker role=${plan.role} ` +
    `target=${markerTargetLabel(plan.target)} ` +
    `marker=${WAKE_MARKERS[plan.moment]} outcome=${outcome}${extra}`;
}

/**
 * Cast one marker, once, bounded, and never at the caller's expense.
 *
 * Read before write, and the read is scoped to the casting role's own identity:
 * a ✅ that role already put on the target means the wake finished, so 👀 is
 * skipped and a repeated ✅ stops there. Another role's award — or a person's —
 * answers nothing here, because awards are per user. ❌ is skipped when this
 * role's ❌ is already there. A duplicate answer to the write is success,
 * because the state the caller wanted is the state that exists.
 *
 * Every decision logs exactly one line naming the role, the target and the
 * outcome — never the token, its prefix or a header.
 */
export async function castWakeMarker(
  plan: WakeMarkerPlan,
  opts: CastWakeMarkerOptions = {},
): Promise<WakeMarkerOutcome> {
  const log = opts.log ?? ((line: string) => console.log(line));
  const name = WAKE_MARKERS[plan.moment];
  const say = (outcome: WakeMarkerOutcome, extra = "") =>
    log(wakeMarkerLine(plan, outcome, extra));

  if (plan.skip) {
    say("skipped", ` reason=${plan.skip}`);
    return "skipped";
  }
  if (!plan.target || !(plan.mrIid > 0) || !plan.token) {
    // `resolveWakeMarkerPlan` names a reason for each of these; a hand-built
    // plan that skipped them still must not throw inside a run hook.
    say("skipped", ` reason=${plan.token ? "no-mr-context" : "no-role-token"}`);
    return "skipped";
  }
  if (!plan.projectId) {
    say("skipped", " reason=no-project");
    return "skipped";
  }
  const target: MarkerTarget = plan.target;
  const noteId = target.kind === "comment" ? target.noteId : undefined;
  const timeoutMs = opts.timeoutMs ?? WAKE_MARKER_TIMEOUT_MS;
  const identity = markerUsername(plan.role).toLowerCase();
  const client: WakeMarkerClient = opts.client ?? createGitLabClient({
    apiUrl: plan.apiUrl,
    projectId: plan.projectId,
    token: plan.token,
  });

  try {
    const outcome = await bounded(async () => {
      const awards = await client.listAwardEmoji({
        mrIid: plan.mrIid,
        ...(noteId != null ? { noteId } : {}),
      });
      // Only this role's own awards answer this role's wake. An award whose
      // author is missing from the answer is not counted — the write then
      // follows, and GitLab's duplicate answer turns it into `already-present`.
      const mine = awards.filter((award) =>
        award.user?.username?.toLowerCase() === identity
      );
      const has = (wanted: WakeMarkerName) =>
        mine.some((award) => award.name === wanted);
      if (has(name)) return { outcome: "already-present" as const };
      // 👀 must not replace a finished run: a ✅ already answers for this wake.
      if (plan.moment === "start" && has(WAKE_MARKERS.finish)) {
        return { outcome: "already-present" as const, reason: "finished" };
      }
      const written = await client.awardEmoji({
        mrIid: plan.mrIid,
        name,
        ...(noteId != null ? { noteId } : {}),
      });
      return written.duplicate
        ? { outcome: "already-present" as const, reason: "duplicate" }
        : { outcome: "cast" as const };
    }, timeoutMs);

    if (outcome === TIMED_OUT) {
      say("failed", ` error=timeout afterMs=${timeoutMs}`);
      return "failed";
    }
    say(
      outcome.outcome,
      "reason" in outcome ? ` reason=${outcome.reason}` : "",
    );
    return outcome.outcome;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    say("failed", ` error=${redactToken(message, plan.token)}`);
    return "failed";
  }
}
