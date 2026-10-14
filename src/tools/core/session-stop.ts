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
 *     label-driven relay dispatch, or from a fresh operator prompt; "restart
 *     inline" is not this tool's job.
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
  if (data.projectId && data.role !== undefined) {
    return nameForTriple(data);
  }
  return null;
}

export async function sessionStop(
  ctx: ToolContext,
  data: SessionStopData,
  client: SessionControlClient | null,
): Promise<SessionStopOutput> {
  assertAllowed(ctx, "session.stop");

  const name = resolveName(data);
  if (!name) {
    return {
      stopped: false,
      error: "session_stop needs sessionName or projectId + role",
    };
  }

  // Prefix-based self-refusal. The operator's conversation session is
  // `agency-operator-<conversationId>` and has no derivable `projectId` to
  // compare against, and the supervisor has no "current session" endpoint — so
  // the rule is the name prefix, not an identity comparison.
  if (name.startsWith(agencyOperatorSessionPrefix())) {
    return {
      stopped: false,
      name,
      error: `refusing to stop the operator's own session: ${name}`,
    };
  }

  if (!client) {
    return { stopped: false, error: "runtime client not configured" };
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
