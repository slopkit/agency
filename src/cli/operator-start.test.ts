import { describe, expect, it } from "vitest";
import {
  OPERATOR_AGENT,
  OPERATOR_REPO_URL_DEFAULT,
} from "../runtime/operator-env.ts";
import { buildStartPrompt, conversationIdFromArgv, dispatchOperatorStart } from "./operator-start.ts";

function fakeClient(existing: unknown) {
  const calls: string[] = [];
  const creates: Array<{
    name?: string;
    agent?: string;
    backend?: string;
    work?: { prompt?: string; context?: unknown };
    workdir?: { kind: string; url: string; ref?: string };
    env?: Record<string, string>;
  }> = [];
  return {
    calls,
    creates,
    client: {
      getByName: async (name: string) => {
        calls.push(`getByName:${name}`);
        return existing;
      },
      create: async (i: {
        name?: string;
        agent?: string;
        work?: { prompt?: string; context?: unknown };
        workdir?: { kind: string; url: string; ref?: string };
        env?: Record<string, string>;
      }) => {
        creates.push(i);
        calls.push(`create:${i.name}`);
        return { id: "new", name: i.name, agent: i.agent ?? "", status: "running" };
      },
      prompt: async (s: { id: string }) => {
        calls.push(`prompt:${s.id}`);
      },
      delete: async (id: string) => {
        calls.push(`delete:${id}`);
      },
    },
  };
}

const base = {
  conversationId: "design-review",
  repoUrl: OPERATOR_REPO_URL_DEFAULT,
  defaultBranch: "main",
  prompt: buildStartPrompt("design-review"),
};

describe("dispatchOperatorStart", () => {
  it("creates the conversation session with the image, clone and env", async () => {
    const { client, calls, creates } = fakeClient(null);
    const out = await dispatchOperatorStart({
      ...base,
      client: client as never,
      env: { GITLAB_TOKEN: "operator-pat" },
    });
    expect(out.action).toBe("create");
    expect(calls).toContain("getByName:agency-operator-design-review");
    expect(calls).toContain("create:agency-operator-design-review");
    expect(creates).toHaveLength(1);
    expect(creates[0]?.agent).toBe(OPERATOR_AGENT);
    expect(creates[0]?.workdir).toEqual({
      kind: "clone",
      url: "https://gitlab.techtailors.net/slopkit/chat-stack.git",
      ref: "main",
    });
    expect(creates[0]?.env).toEqual({ GITLAB_TOKEN: "operator-pat" });
    expect(creates[0]?.work?.context).toEqual({
      conversationId: "kit-operator-design-review",
      role: "operator",
      mode: "start",
    });
  });

  it("prompts a live session without creating a second one", async () => {
    const { client, calls, creates } = fakeClient({
      id: "live",
      name: "agency-operator-design-review",
      agent: OPERATOR_AGENT,
      status: "running",
    });
    const out = await dispatchOperatorStart({ ...base, client: client as never });
    expect(out).toEqual({ action: "prompt", id: "live" });
    expect(calls).toContain("prompt:live");
    expect(creates).toEqual([]);
  });

  it("replaces a dead session instead of prompting it", async () => {
    const { client, calls } = fakeClient({
      id: "dead",
      name: "agency-operator-design-review",
      agent: OPERATOR_AGENT,
      status: "stopped",
    });
    const out = await dispatchOperatorStart({ ...base, client: client as never });
    expect(out.action).toBe("create");
    expect(calls).toContain("delete:dead");
    expect(calls).toContain("create:agency-operator-design-review");
  });

  it("rejects a missing or unsafe conversation id", async () => {
    const { client } = fakeClient(null);
    await expect(
      dispatchOperatorStart({ ...base, conversationId: "  ", client: client as never }),
    ).rejects.toThrow(/operatorConversationId/);
    await expect(
      dispatchOperatorStart({ ...base, conversationId: "a b", client: client as never }),
    ).rejects.toThrow(/operatorConversationId/);
  });
});

describe("conversationIdFromArgv", () => {
  it("reads --conversation-id in both spellings", () => {
    expect(conversationIdFromArgv(["--conversation-id", "x"])).toBe("x");
    expect(conversationIdFromArgv(["--conversation-id=x"])).toBe("x");
  });

  it("returns undefined when the flag is absent or empty", () => {
    expect(conversationIdFromArgv([])).toBeUndefined();
    expect(conversationIdFromArgv(["--conversation-id"])).toBeUndefined();
    expect(conversationIdFromArgv(["--conversation-id="])).toBeUndefined();
  });
});
