/**
 * Flue-free session-stop body.
 *
 * The operator is not a Flue role, so this body is only reached through the
 * OpenCode adapter (`src/tools/opencode/session-stop.ts`). It carries no
 * `@flue/runtime` import and knows the runtime only through the narrow,
 * injected `SessionControlClient`.
 *
 * Two deliberate non-behaviors, both in the SPEC:
 *   - It never writes a `status::` label: the operator's authority is the
 *     runtime token, not a state-machine edge (mirrors `session-transcripts`).
 *   - It never re-dispatches. A stopped session comes back through the normal
 *     label-driven relay dispatch, from a fresh operator prompt, or from an
 *     operator comment on the MR that names `@bot-<role>` — the operator's own
 *     route from inside the MR; "restart inline" is not this tool's job.
 *
 * Self-refusal reads `KIT_SESSION_NAME`, the same session-identity contract the
 * subscription tools use (`operatorCreateEnv`'s `ownerSession` fills it), plus
 * the operator name prefix.
 */
import type { SessionControlClient } from "../../runtime/session-control.ts";
import {
  agencyOperatorSessionPrefix,
  agencySessionName,
} from "../../runtime/session.ts";
import type { ToolContext } from "../types.ts";
import { assertAllowed } from "./acl.ts";

export type SessionStopData = {
  /** Exact session name. */
  sessionName?: string;
  /** Triple form, resolved through `agencySessionName`. */
  projectId?: string;
  mrIid?: number;
  role?: string;
};

export type SessionStopOutput = {
  stopped: boolean;
  /** The session name the call resolved to. */
  name?: string;
  error?: string;
  /** Ambiguous resolution: the matching names, untouched. */
  candidates?: string[];
};

/** The session's own name, as the entry point exports it. */
function currentSessionName(env: NodeJS.ProcessEnv): string {
  return (env.KIT_SESSION_NAME || "").trim();
}

/**
 * Whether `name` is an operator session we must not stop.
 *
 * Two rules, both needed:
 *   - The caller's own session, compared against `KIT_SESSION_NAME`. The entry
 *     point supplies it on create (`operatorCreateEnv`'s `ownerSession`), the
 *     same contract the subscription tools read, so a tool call can never name
 *     the session it is running in.
 *   - Any name under `agencyOperatorSessionPrefix()`, because the operator must
 *     never stop an operator session even when it cannot tell whose it is.
 */
function isSelfOrOperator(
  name: string,
  env: NodeJS.ProcessEnv,
): "self" | "operator" | null {
  const own = currentSessionName(env);
  if (own && name === own) return "self";
  if (name.startsWith(agencyOperatorSessionPrefix())) return "operator";
  return null;
}

/**
 * The name the triple form resolves to. Goes through `agencySessionName`, whose
 * `mrIid <= 0` branch yields the `push-` slot — so a triple resolves to exactly
 * what the relay dispatches for both a normal MR and a direct push. A
 * hand-built string would miss the push branch.
 */
function nameForTriple(data: SessionStopData): string {
  return agencySessionName(data.projectId ?? "", data.mrIid ?? 0, data.role ?? "");
}

/**
 * Resolve the call to a target name, independent of the runtime.
 *
 * Returns the resolved name, or `null` when the data named nothing. Both forms
 * collapse to one string: the triple through `agencySessionName`, the exact form
 * verbatim. That is what makes the runtime match below a plain name equality.
 */
function resolveName(data: SessionStopData): string | null {
  const exact = data.sessionName?.trim();
  if (exact) return exact;
  // A triple needs a non-empty projectId and role; an empty role would build a
  // truncated `agency-<project>-<iid>-` name that matches nothing real.
  if (data.projectId && (data.role || "").trim()) {
    return nameForTriple(data);
  }
  return null;
}

export async function sessionStop(
  ctx: ToolContext,
  data: SessionStopData,
  client: SessionControlClient | null,
  env: NodeJS.ProcessEnv = process.env,
): Promise<SessionStopOutput> {
  assertAllowed(ctx, "session.stop");

  const name = resolveName(data);
  if (!name) {
    return {
      stopped: false,
      error: "session_stop needs sessionName or projectId + role",
    };
  }

  // Deny rule, checked before the runtime call: one supervisor call saved, and
  // an operator session can never be deleted even if `list()` later disagrees.
  const refusal = isSelfOrOperator(name, env);
  if (refusal) {
    return {
      stopped: false,
      name,
      error: refusal === "self"
        ? `refusing to stop this session (session_stop is for other sessions)`
        : `refusing to stop the operator's own session: ${name}`,
    };
  }

  if (!client) {
    return {
      stopped: false,
      error:
        "runtime client not configured (KIT_SESSION_CONTROL_TOKEN): this session was " +
        "not started through an operator entry point",
    };
  }

  // One `list()` snapshot, matched on exact name. The name is the identity the
  // relay creates on (it is what `agencySessionName` built), so there is no
  // by-id race to reconcile and no second lookup.
  const listed = await client.list();
  const hits = listed.filter((s) => s.name === name);
  if (hits.length === 0) {
    return { stopped: false, name, error: `no session ${name}` };
  }
  if (hits.length > 1) {
    return {
      stopped: false,
      name,
      error: `multiple sessions match ${name}`,
      candidates: hits.map((s) => s.name ?? s.id).sort(),
    };
  }

  // `delete` is the stop: Rig aborts the run and wipes the session. The
  // supervisor exposes no `stop`, so there is nothing else to call.
  await client.delete(hits[0].id);
  return { stopped: true, name };
}
