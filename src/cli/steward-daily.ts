#!/usr/bin/env node
import { RuntimeClient } from "@slopkit/runtime-client";
import { stewardConversationId } from "../agent-ci/conversation-id.ts";
import {
  agencyStewardSessionName,
  agencyStewardSessionPrefix,
} from "../runtime/session.ts";
import { stewardCreateEnv } from "../runtime/steward-env.ts";

const AGENT = "repo.slopkit.dev/agency-steward:latest";

export type StewardRuntimeClient = {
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
    /** Extra env merged into the session service (Rig create-env support). */
    env?: Record<string, string>;
  }) => Promise<{ id: string; name?: string; agent: string; status: string }>;
  prompt: (session: { id: string }, prompt: string) => Promise<unknown>;
  delete: (id: string) => Promise<void>;
};

export function buildDailyPrompt(date: string): string {
  return [
    `Daily steward review for ${date}.`,
    "Read yesterday's wiki entry, gather evidence for the last 7 days plus open kit::* MRs, research best practices, and open at most one draft kit::spec MR if there is an evidence-backed improvement. Finish with a daily wiki entry.",
  ].join(" ");
}

function daysBetween(a: string, b: string): number {
  const ms = Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`);
  return Math.round(ms / 86_400_000);
}

export async function dispatchStewardDaily(opts: {
  client: StewardRuntimeClient;
  date: string;
  agencyRepoUrl: string;
  defaultBranch: string;
  projectId: string;
  projectPath: string;
  /** Extra create-time env (see `stewardCreateEnv`). */
  env?: Record<string, string>;
}): Promise<{ action: "create" | "prompt"; id: string; pruned: number }> {
  const name = agencyStewardSessionName(opts.date);
  const existing = await opts.client.getByName(name);

  const pruneBefore = opts.date;
  const all = await opts.client.list();
  const old = all.filter((s) =>
    (s.name ?? "").startsWith(agencyStewardSessionPrefix()) &&
    (s.name ?? "") < name &&
    daysBetween(
      pruneBefore,
      (s.name ?? "").replace(agencyStewardSessionPrefix(), ""),
    ) > 7
  );
  for (const s of old) await opts.client.delete(s.id);

  const prompt = buildDailyPrompt(opts.date);
  if (
    existing &&
    (existing.status === "running" || existing.status === "idle" ||
      existing.status === "creating")
  ) {
    await opts.client.prompt(existing, prompt);
    return { action: "prompt", id: existing.id, pruned: old.length };
  }
  if (existing) await opts.client.delete(existing.id);
  const created = await opts.client.create({
    name,
    agent: AGENT,
    backend: "nix",
    work: {
      prompt,
      context: {
        conversationId: stewardConversationId(opts.date),
        projectId: opts.projectId,
        projectPath: opts.projectPath,
        role: "steward",
        date: opts.date,
        mode: "daily",
      },
    },
    workdir: { kind: "clone", url: opts.agencyRepoUrl, ref: opts.defaultBranch },
    ...(opts.env ? { env: opts.env } : {}),
  });
  return { action: "create", id: created.id, pruned: old.length };
}

async function main(): Promise<void> {
  const date = new Date().toISOString().slice(0, 10);
  const client = RuntimeClient.fromEnv(process.env);
  const result = await dispatchStewardDaily({
    client: client as unknown as StewardRuntimeClient,
    date,
    agencyRepoUrl: process.env.KIT_AGENCY_REPO_URL ||
      "https://gitlab.techtailors.net/slopkit/agency.git",
    defaultBranch: process.env.CI_DEFAULT_BRANCH || "main",
    projectId: process.env.CI_PROJECT_ID || "",
    projectPath: process.env.CI_PROJECT_PATH || "slopkit/agency",
    env: stewardCreateEnv(process.env),
  });
  console.log(
    `steward-daily ${result.action} id=${result.id} pruned=${result.pruned}`,
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
