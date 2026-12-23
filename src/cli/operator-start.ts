#!/usr/bin/env node
import { roleRuntimeClient } from "../runtime/role-runtime.ts";
import { mintOperatorControlToken, refreshOperatorControlToken } from "../runtime/rig-mint.ts";
import {
  assertConversationId,
  operatorConversationId,
} from "../agent-ci/conversation-id.ts";
import { errorMessage } from "../errors.ts";
import {
  OPERATOR_AGENT,
  OPERATOR_REPO_URL_DEFAULT,
  operatorCreateEnv,
} from "../runtime/operator-env.ts";
import {
  agencyOperatorSessionName,
  isLiveStatus,
  isResumableStatus,
} from "../runtime/session.ts";

/**
 * A convenience for scripting a conversation start. The happy path is the Rig
 * runtime UI (start a conversation) or an `@bot-operator` mention — there is no
 * CI job, and nothing here is required for the operator lane to work.
 */

export type OperatorRuntimeClient = {
  getByName: (
    name: string,
  ) => Promise<
    { id: string; name?: string; agent: string; status: string } | null
  >;
  create: (input: {
    name?: string;
    agent: string;
    backend?: "nix";
    work?: { prompt?: string; context?: unknown };
    workdir?: { kind: "clone"; url: string; ref?: string };
    /** Extra create-time env (see `operatorCreateEnv`). */
    env?: Record<string, string>;
  }) => Promise<{ id: string; name?: string; agent: string; status: string }>;
  prompt: (session: { id: string }, prompt: string) => Promise<unknown>;
  /** Wake a parked session on its home so its transcript survives. */
  resume?: (id: string) => Promise<{ id: string; status: string }>;
  delete: (id: string) => Promise<void>;
};

export function buildStartPrompt(conversationId: string): string {
  return [
    `Start or continue the operator conversation "${conversationId}".`,
    "You are one long-lived conversation session with a single `slopkit/chat-stack` checkout.",
    "Clone another project into your workdir when you decide to work on it, and reuse that checkout on later turns instead of re-cloning.",
  ].join(" ");
}

export async function dispatchOperatorStart(opts: {
  client: OperatorRuntimeClient;
  conversationId: string;
  repoUrl: string;
  defaultBranch: string;
  prompt: string;
  /**
   * Extra create-time env (see `operatorCreateEnv`). A function is called only
   * when a session is created, so a control token is not minted for a session
   * that is only prompted.
   */
  env?: Record<string, string> | (() => Promise<Record<string, string> | undefined>);
  /**
   * Runs before an existing session is prompted: the caller hands it a fresh
   * control token there (`refreshOperatorControlToken`), since its create-time
   * env keeps the one it started with.
   */
  beforePrompt?: (session: { id: string }) => Promise<unknown>;
  /**
   * Extra `work.context` merged over the default (`conversationId`, `role`,
   * `mode: "start"`). The relay's start panel adds the picked project and MR so
   * a start is distinguishable from a hand-started CLI session.
   */
  context?: Record<string, unknown>;
}): Promise<{ action: "create" | "prompt"; id: string }> {
  const id = assertConversationId(opts.conversationId);
  const name = agencyOperatorSessionName(id);
  const existing = await opts.client.getByName(name);
  if (existing && isLiveStatus(existing.status)) {
    await opts.beforePrompt?.(existing);
    await opts.client.prompt(existing, opts.prompt);
    return { action: "prompt", id: existing.id };
  }
  // A parked session is woken where it lives, so the conversation continues
  // instead of starting over. A failed resume falls through to the recreate.
  if (existing && isResumableStatus(existing.status) && opts.client.resume) {
    try {
      const woken = await opts.client.resume(existing.id);
      if (isLiveStatus(woken.status)) {
        await opts.beforePrompt?.(woken);
        await opts.client.prompt(woken, opts.prompt);
        return { action: "prompt", id: woken.id };
      }
    } catch (error) {
      const message = errorMessage(error);
      console.error(
        `operator-start: resume failed id=${existing.id}: ${message}`,
      );
    }
  }
  // A dead session keeps its name, so clear it before recreating.
  if (existing) await opts.client.delete(existing.id);
  const env = typeof opts.env === "function" ? await opts.env() : opts.env;
  const created = await opts.client.create({
    name,
    agent: OPERATOR_AGENT,
    backend: "nix",
    work: {
      prompt: opts.prompt,
      context: {
        conversationId: operatorConversationId(id),
        role: "operator",
        mode: "start",
        ...opts.context,
      },
    },
    workdir: {
      kind: "clone",
      url: opts.repoUrl,
      ref: opts.defaultBranch,
    },
    ...(env ? { env } : {}),
  });
  return { action: "create", id: created.id };
}

/** `--conversation-id <id>` (space- or `=`-separated), else undefined. */
export function conversationIdFromArgv(
  argv: string[] = process.argv.slice(2),
): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? "";
    if (arg === "--conversation-id") {
      return (argv[i + 1] ?? "").trim() || undefined;
    }
    if (arg.startsWith("--conversation-id=")) {
      return arg.slice("--conversation-id=".length).trim() || undefined;
    }
  }
  return undefined;
}

async function main(): Promise<void> {
  const conversationId = conversationIdFromArgv() ||
    (process.env.KIT_OPERATOR_CONVERSATION || "").trim();
  if (!conversationId) {
    console.error(
      "operator-start: a conversation id is required (--conversation-id <id> or KIT_OPERATOR_CONVERSATION)",
    );
    process.exit(2);
  }
  assertConversationId(conversationId);
  const client = roleRuntimeClient("operator", process.env);
  const name = agencyOperatorSessionName(conversationId);
  const result = await dispatchOperatorStart({
    client: client as unknown as OperatorRuntimeClient,
    conversationId,
    repoUrl: process.env.KIT_OPERATOR_REPO_URL || OPERATOR_REPO_URL_DEFAULT,
    defaultBranch: process.env.CI_DEFAULT_BRANCH || "main",
    prompt: buildStartPrompt(conversationId),
    env: async () =>
      operatorCreateEnv(process.env, {
        ownerSession: name,
        controlToken: await mintOperatorControlToken(process.env, fetch, name),
      }),
    beforePrompt: (session) => refreshOperatorControlToken(process.env, { id: session.id, name }),
  });
  console.log(`operator-start ${result.action} id=${result.id}`);
}

if (import.meta.main) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
