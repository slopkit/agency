#!/usr/bin/env node
import { RuntimeClient } from "@slopkit/runtime-client";
import { guardianConversationId } from "../agent-ci/conversation-id.ts";
import {
  agencyGuardianSessionName,
  agencyGuardianSessionPrefix,
} from "../runtime/session.ts";
import { guardianCreateEnv } from "../runtime/guardian-env.ts";
import {
  withDispatchRetry,
  type DispatchRetryOpts,
} from "../runtime/dispatch-retry.ts";

const AGENT = "repo.slopkit.dev/agency-guardian:latest";

export type GuardianRuntimeClient = {
  getByName: (
    name: string,
  ) => Promise<
    { id: string; name?: string; agent: string; status: string } | null
  >;
  list: () => Promise<
    Array<{ id: string; name?: string; agent: string; status: string }>
  >;
  create: (input: {
    name?: string;
    agent: string;
    backend?: "nix";
    work?: { prompt?: string; context?: unknown };
    workdir?: { kind: "clone"; url: string; ref?: string };
    env?: Record<string, string>;
  }) => Promise<{ id: string; name?: string; agent: string; status: string }>;
  prompt: (session: { id: string }, prompt: string) => Promise<unknown>;
  delete: (id: string) => Promise<void>;
};

export function buildDailyPrompt(projectPath: string, date: string): string {
  return [
    `Daily guardian review for ${projectPath} on ${date}.`,
    "First align the protector layout: move legacy root `protector.stack.nix`/`protector.expect.nix` into `.protector/` and run `protector sync` to regenerate `.protector/flake.nix`/`.protector/flake.lock`; if you changed the layout, that is the day's ONE `kit::protector` MR. Otherwise read `.protector/expect.nix`, rank its suppressed violations, open ONE draft kit::spec MR for the most impactful 1-5 (refactor-only), then merge it.",
  ].join(" ");
}

function daysBetween(a: string, b: string): number {
  const ms = Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`);
  return Math.round(ms / 86_400_000);
}

export async function dispatchGuardianDaily(opts: {
  client: GuardianRuntimeClient;
  date: string;
  repoUrl: string;
  defaultBranch: string;
  projectId: string;
  projectPath: string;
  /** Extra create-time env (see `guardianCreateEnv`). */
  env?: Record<string, string>;
  /** The wait between retries; a test injects a no-op (production: 10 s, 30 s). */
  retrySleep?: (ms: number) => Promise<void>;
}): Promise<{ action: "create" | "prompt"; id: string; pruned: number }> {
  // Reads only, for the same reason as the steward: a prune is idempotent and
  // nothing has been created when these run.
  const retry: DispatchRetryOpts = opts.retrySleep
    ? { sleep: opts.retrySleep }
    : {};
  const run = <T>(label: string, call: () => Promise<T>): Promise<T> =>
    withDispatchRetry(`guardian-daily ${label}`, call, retry);
  const name = agencyGuardianSessionName(opts.projectId, opts.date);
  const existing = await run("getByName", () => opts.client.getByName(name));

  const all = await run("list", () => opts.client.list());
  const prefix = agencyGuardianSessionPrefix(opts.projectId);
  const old = all.filter((s) =>
    (s.name ?? "").startsWith(prefix) &&
    (s.name ?? "") < name &&
    daysBetween(opts.date, (s.name ?? "").replace(prefix, "")) > 7
  );
  for (const s of old) {
    await run(`delete ${s.id}`, () => opts.client.delete(s.id));
  }

  const prompt = buildDailyPrompt(opts.projectPath, opts.date);
  if (
    existing &&
    (existing.status === "running" || existing.status === "idle" ||
      existing.status === "creating")
  ) {
    await opts.client.prompt(existing, prompt);
    return { action: "prompt", id: existing.id, pruned: old.length };
  }
  if (existing) {
    await run(`delete ${existing.id}`, () => opts.client.delete(existing.id));
  }
  const created = await opts.client.create({
    name,
    agent: AGENT,
    backend: "nix",
    work: {
      prompt,
      context: {
        conversationId: guardianConversationId(opts.projectId, opts.date),
        projectId: opts.projectId,
        projectPath: opts.projectPath,
        role: "guardian",
        date: opts.date,
        mode: "daily",
      },
    },
    workdir: { kind: "clone", url: opts.repoUrl, ref: opts.defaultBranch },
    ...(opts.env ? { env: opts.env } : {}),
  });
  return { action: "create", id: created.id, pruned: old.length };
}

async function main(): Promise<void> {
  const date = new Date().toISOString().slice(0, 10);
  const client = RuntimeClient.fromEnv(process.env);
  const projectUrl = process.env.CI_PROJECT_URL || "";
  const result = await dispatchGuardianDaily({
    client: client as unknown as GuardianRuntimeClient,
    date,
    repoUrl: process.env.KIT_GUARDIAN_REPO_URL ||
      (projectUrl ? `${projectUrl}.git` : ""),
    defaultBranch: process.env.CI_DEFAULT_BRANCH || "main",
    projectId: process.env.CI_PROJECT_ID || "",
    projectPath: process.env.CI_PROJECT_PATH || "",
    env: guardianCreateEnv(process.env),
  });
  console.log(
    `guardian-daily ${result.action} id=${result.id} pruned=${result.pruned}`,
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
