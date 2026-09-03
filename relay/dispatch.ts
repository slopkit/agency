import { flueConversationId } from "../src/agent-ci/conversation-id.ts";
import type { PreflightDecision } from "../src/agent-ci/preflight.ts";
import { consumeColdStartHint } from "../src/relay/cold-start.ts";
import { resolveJobClone } from "../src/relay/clone.ts";
import type { AgentWork } from "../src/relay/types.ts";
import type {
  CreateSessionInput,
  RuntimeSession,
} from "@slopkit/runtime-client";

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

async function createSession(
  work: AgentWork,
  prompt: string,
  deps: DispatchDeps,
): Promise<RuntimeSession> {
  const clone = deps.resolveClone
    ? await deps.resolveClone(work)
    : undefined;
  const host = deps.imageHost ?? "repo.slopkit.dev";
  return deps.client.create({
    name: agencySessionName(work.projectId, work.mrIid, work.role),
    agent: agencyImageRef(work.role, host),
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
      },
    },
    workdir: clone
      ? { kind: "clone", url: clone.cloneUrl, ref: clone.branch }
      : undefined,
  });
}

export async function wipeMrSessions(
  client: RuntimeApi,
  projectId: string,
  mrIid: number,
): Promise<number> {
  const prefix = agencySessionPrefix(projectId, mrIid);
  const sessions = await client.list();
  const matches = sessions.filter((s) => (s.name ?? "").startsWith(prefix));
  for (const session of matches) {
    await client.delete(session.id);
  }
  return matches.length;
}

export async function dispatchAgentWork(
  work: AgentWork,
  deps: DispatchDeps,
): Promise<{ id: string; action: DispatchAction }> {
  if (work.mode === "wipe" || work.role === "wipe") {
    const n = await wipeMrSessions(deps.client, work.projectId, work.mrIid);
    return { id: `wipe-${n}`, action: "wipe" };
  }

  let prompt = work.message;
  const preflight = deps.preflight;
  if (preflight && work.mode !== "split" && work.mode !== "epic-split") {
    const decision = await preflight(work);
    if (decision.skip) {
      return { id: "skip", action: "skip" };
    }
    prompt = decision.message;
  }

  const consume = deps.consumeColdStart ?? consumeColdStartHint;
  if (consume(work.projectId, work.mrIid)) {
    prompt = [
      "This MR was closed or merged and then reopened. The previous session was wiped.",
      "Start cold: re-read the plan and notes, do not assume prior sandbox state.",
      "",
      prompt,
    ].join("\n");
  }

  const name = agencySessionName(work.projectId, work.mrIid, work.role);
  const existing = await deps.client.getByName(name);

  if (!existing) {
    const created = await createSession(work, prompt, deps);
    return { id: created.id, action: "create" };
  }

  if (FAILED_STATUSES.has(existing.status)) {
    await deps.client.delete(existing.id);
    const created = await createSession(work, prompt, deps);
    return { id: created.id, action: "create" };
  }

  await deps.client.prompt(existing, prompt);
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
  return resolveJobClone({
    projectId: work.projectId,
    mrIid: work.mrIid,
    apiUrl,
    token,
  });
}
