import { flueConversationId } from "../src/agent-ci/conversation-id.ts";
import type { PreflightDecision } from "../src/agent-ci/preflight.ts";
import { consumeColdStartHint } from "../src/relay/cold-start.ts";
import { resolveJobClone } from "../src/relay/clone.ts";
import type { AgentWork } from "../src/relay/types.ts";
import type {
  CreateSessionInput,
  RuntimeSession,
} from "@slopkit/runtime-client";
import { getRelayObservability } from "./observability.ts";
export type DispatchAction = "create" | "prompt" | "wipe" | "skip";

/** Structural supervisor API — mocks do not need the RuntimeClient class. */
export type RuntimeApi = {
  getByName: (name: string) => Promise<RuntimeSession | null>;
  list: () => Promise<RuntimeSession[]>;
  create: (input: CreateSessionInput) => Promise<RuntimeSession>;
  prompt: (session: RuntimeSession, prompt: string) => Promise<unknown>;
  delete: (id: string) => Promise<void>;
};

const FAILED_STATUSES = new Set(["failed", "stopped", "suspended"]);

export function agencySessionName(
  projectId: string,
  mrIid: number,
  role: string,
): string {
  return `agency-${projectId}-${mrIid}-${role}`;
}

export function agencySessionPrefix(projectId: string, mrIid: number): string {
  return `agency-${projectId}-${mrIid}-`;
}

export function agencyImageRef(role: string, host = "repo.slopkit.dev"): string {
  return `${host}/agency-${role}:latest`;
}

export type DispatchDeps = {
  client: RuntimeApi;
  preflight?: (work: AgentWork) => Promise<PreflightDecision>;
  resolveClone?: (work: AgentWork) => Promise<{ cloneUrl: string; branch: string }>;
  consumeColdStart?: (projectId: string, mrIid: number) => boolean;
  imageHost?: string;
};

function relayLog(message: string): void {
  console.log(`relay: ${message}`);
}

function promptMeta(prompt: string): string {
  const first = prompt.replace(/\s+/g, " ").trim().slice(0, 80);
  const ellipsis = prompt.trim().length > 80 ? "…" : "";
  return `promptBytes=${Buffer.byteLength(prompt, "utf8")} preview=${JSON.stringify(first + ellipsis)}`;
}

async function createSession(
  work: AgentWork,
  prompt: string,
  deps: DispatchDeps,
): Promise<RuntimeSession> {
  const name = agencySessionName(work.projectId, work.mrIid, work.role);
  const host = deps.imageHost ?? "repo.slopkit.dev";
  const agent = agencyImageRef(work.role, host);
  relayLog(
    `create begin name=${name} agent=${agent} mode=${work.mode ?? "agent"} ` +
      `reason=${work.reason} ${promptMeta(prompt)}`,
  );
  let clone: { cloneUrl: string; branch: string } | undefined;
  if (deps.resolveClone) {
    try {
      clone = await deps.resolveClone(work);
      relayLog(
        `create clone ok name=${name} url=${clone.cloneUrl} ref=${clone.branch}`,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`relay: create clone failed name=${name}: ${message}`);
      throw error;
    }
  } else {
    relayLog(`create clone skipped name=${name} (no resolver)`);
  }
  try {
    const created = await deps.client.create({
      name,
      agent,
      backend: "nix",
      work: {
        prompt,
        event: {
          conversationId: flueConversationId({
            mrId: work.mrId,
            role: work.role,
            mode: work.mode,
          }),
          projectId: work.projectId,
          mrIid: work.mrIid,
          mrId: work.mrId,
          role: work.role,
          mode: work.mode ?? "agent",
          ...(work.projectPath ? { projectPath: work.projectPath } : {}),
        },
      },
      workdir: clone
        ? { kind: "clone", url: clone.cloneUrl, ref: clone.branch }
        : undefined,
    });
    relayLog(
      `create accepted name=${name} id=${created.id} status=${created.status}`,
    );
    return created;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Concurrent webhooks often race create on the same name. The winner already
    // carries the initial prompt — do not block on a second prompt while creating.
    if (/session name already exists/i.test(message)) {
      const existing = await deps.client.getByName(name);
      if (existing && !FAILED_STATUSES.has(existing.status)) {
        if (existing.status === "creating") {
          relayLog(
            `create raced name=${name} → skip prompt id=${existing.id} (still creating)`,
          );
          return existing;
        }
        relayLog(
          `create raced name=${name} → prompt id=${existing.id} status=${existing.status}`,
        );
        await deps.client.prompt(existing, prompt);
        return existing;
      }
    }
    console.error(`relay: create failed name=${name}: ${message}`);
    throw error;
  }
}

export async function wipeMrSessions(
  client: RuntimeApi,
  projectId: string,
  mrIid: number,
): Promise<number> {
  const prefix = agencySessionPrefix(projectId, mrIid);
  const sessions = await client.list();
  const matches = sessions.filter((s) => (s.name ?? "").startsWith(prefix));
  relayLog(
    `wipe begin project=${projectId} mr=!${mrIid} prefix=${prefix} ` +
      `matches=${matches.map((s) => s.name ?? s.id).join(",") || "(none)"}`,
  );
  for (const session of matches) {
    await client.delete(session.id);
    relayLog(`wipe deleted id=${session.id} name=${session.name ?? ""}`);
  }
  return matches.length;
}

export async function dispatchAgentWork(
  work: AgentWork,
  deps: DispatchDeps,
): Promise<{ id: string; action: DispatchAction }> {
  const obs = getRelayObservability();
  const baseEvent = {
    kind: "dispatch",
    projectId: work.projectId,
    mrIid: work.mrIid,
    role: work.role,
  };
  relayLog(
    `dispatch begin project=${work.projectId} mr=!${work.mrIid} ` +
      `role=${work.role} mode=${work.mode ?? "agent"} reason=${work.reason}`,
  );
  if (work.mode === "wipe" || work.role === "wipe") {
    const n = await wipeMrSessions(deps.client, work.projectId, work.mrIid);
    relayLog(
      `dispatch done action=wipe project=${work.projectId} mr=!${work.mrIid} deleted=${n}`,
    );
    obs.recordEvent({
      ...baseEvent,
      action: "wipe",
      detail: `deleted=${n}`,
      ok: true,
    });
    return { id: `wipe-${n}`, action: "wipe" };
  }

  let prompt = work.message;
  const preflight = deps.preflight;
  if (preflight && work.mode !== "split" && work.mode !== "epic-split") {
    const decision = await preflight(work);
    if (decision.skip) {
      relayLog(
        `dispatch skip project=${work.projectId} mr=!${work.mrIid} ` +
          `role=${work.role} reason=${decision.reason}`,
      );
      obs.recordEvent({
        ...baseEvent,
        action: "skip",
        sessionName: agencySessionName(work.projectId, work.mrIid, work.role),
        detail: decision.reason,
        ok: true,
      });
      return { id: "skip", action: "skip" };
    }
    prompt = decision.message;
    relayLog(
      `dispatch preflight ok project=${work.projectId} mr=!${work.mrIid} ` +
        `role=${work.role} priorSuccessAt=${decision.priorSuccessAt ?? "none"} ` +
        `${promptMeta(prompt)}`,
    );
  } else if (work.mode === "split" || work.mode === "epic-split") {
    relayLog(
      `dispatch preflight bypassed mode=${work.mode} role=${work.role}`,
    );
  }

  const consume = deps.consumeColdStart ?? consumeColdStartHint;
  if (consume(work.projectId, work.mrIid)) {
    relayLog(
      `dispatch cold-start prepend project=${work.projectId} mr=!${work.mrIid}`,
    );
    prompt = [
      "This MR was closed or merged and then reopened. The previous session was wiped.",
      "Start cold: re-read the plan and notes, do not assume prior sandbox state.",
      "",
      prompt,
    ].join("\n");
  }

  const name = agencySessionName(work.projectId, work.mrIid, work.role);
  const existing = await deps.client.getByName(name);
  relayLog(
    `dispatch lookup name=${name} existing=${
      existing
        ? `id=${existing.id} status=${existing.status}`
        : "none"
    }`,
  );

  if (!existing) {
    const created = await createSession(work, prompt, deps);
    relayLog(
      `dispatch done action=create name=${name} id=${created.id} status=${created.status}`,
    );
    obs.recordEvent({
      ...baseEvent,
      action: "create",
      sessionName: name,
      sessionId: created.id,
      detail: `status=${created.status}`,
      ok: true,
    });
    return { id: created.id, action: "create" };
  }

  if (FAILED_STATUSES.has(existing.status)) {
    relayLog(
      `dispatch recreate name=${name} priorStatus=${existing.status} id=${existing.id}`,
    );
    await deps.client.delete(existing.id);
    const created = await createSession(work, prompt, deps);
    relayLog(
      `dispatch done action=create name=${name} id=${created.id} status=${created.status} (recreated)`,
    );
    obs.recordEvent({
      ...baseEvent,
      action: "create",
      sessionName: name,
      sessionId: created.id,
      detail: `recreated status=${created.status}`,
      ok: true,
    });
    return { id: created.id, action: "create" };
  }

  relayLog(
    `dispatch prompt name=${name} id=${existing.id} status=${existing.status} ` +
      `${promptMeta(prompt)}`,
  );
  try {
    await deps.client.prompt(existing, prompt);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`relay: prompt failed name=${name} id=${existing.id}: ${message}`);
    obs.recordEvent({
      ...baseEvent,
      action: "prompt",
      sessionName: name,
      sessionId: existing.id,
      detail: message,
      ok: false,
    });
    throw error;
  }
  relayLog(`dispatch done action=prompt name=${name} id=${existing.id}`);
  obs.recordEvent({
    ...baseEvent,
    action: "prompt",
    sessionName: name,
    sessionId: existing.id,
    ok: true,
  });
  return { id: existing.id, action: "prompt" };
}

/** Default clone resolver using RELAY_GITLAB_TOKEN / GITLAB_TOKEN. */
export async function resolveCloneFromEnv(
  work: AgentWork,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ cloneUrl: string; branch: string }> {
  const token = env.GITLAB_TOKEN || env.GITLAB_GROUP_ACCESS_TOKEN || "";
  const apiUrl = env.CI_API_V4_URL ||
    `https://${env.GITLAB_HOST || "gitlab.techtailors.net"}/api/v4`;
  if (!token) {
    throw new Error("GITLAB_TOKEN required to resolve MR clone URL");
  }
  const branch =
    work.mode === "split" || work.mode === "epic-split" ? "target" : "source";
  return resolveJobClone({
    projectId: work.projectId,
    mrIid: work.mrIid,
    apiUrl,
    token,
    branch,
  });
}
