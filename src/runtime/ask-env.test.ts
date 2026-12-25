import { describe, expect, it, vi } from "vitest";
import { askCreateEnv, askFetch, askUrlFromEnv } from "./ask-env.ts";
import { operatorCreateEnv } from "./operator-env.ts";
import { roleCreateEnv } from "./role-env.ts";

const relay = { SMARTASS_TOKEN: " eyJ.ask ", RIG_RUNTIME_URL: "https://rig-runtime.slopkit.dev" };

describe("askCreateEnv", () => {
  it("forwards the token and the relay's runtime", () => {
    expect(askCreateEnv(relay)).toEqual({
      SMARTASS_TOKEN: "eyJ.ask",
      SMARTASS_RUNTIME_URL: "https://rig-runtime.slopkit.dev",
    });
  });

  it("prefers its own runtime over the relay's", () => {
    expect(askCreateEnv({ ...relay, SMARTASS_RUNTIME_URL: "http://127.0.0.1:7777" })).toMatchObject({
      SMARTASS_RUNTIME_URL: "http://127.0.0.1:7777",
    });
  });

  it("forwards nothing without a token or a runtime", () => {
    expect(askCreateEnv({ RIG_RUNTIME_URL: "https://r" })).toEqual({});
    expect(askCreateEnv({ SMARTASS_TOKEN: " ", RIG_RUNTIME_URL: "https://r" })).toEqual({});
    expect(askCreateEnv({ SMARTASS_TOKEN: "t" })).toEqual({});
  });

  it("reaches a role's session whatever its memory backend", () => {
    for (const groups of [undefined, "slopkit"]) {
      expect(
        roleCreateEnv({
          role: "developer",
          token: "pat",
          projectPath: "slopkit/rig",
          env: { ...relay, KIT_MEMORY_GROUP: "slopkit", KIT_MEMORY_LAYER_GROUPS: groups },
          emptyAnswer: "omit-env",
        }),
      ).toMatchObject({ SMARTASS_TOKEN: "eyJ.ask" });
    }
  });

  it("does not make a session for a role that has nothing else", () => {
    expect(roleCreateEnv({ role: "developer", env: relay, emptyAnswer: "omit-env" })).toBeUndefined();
  });

  it("does not reach the operator, which mounts no such tool", () => {
    expect(operatorCreateEnv({ ...relay, KIT_TOKEN_OPERATOR: "pat" })).not.toHaveProperty(
      "SMARTASS_TOKEN",
    );
  });
});

describe("askUrlFromEnv", () => {
  const url = "http://127.0.0.1:41234/mcp";
  it("needs both the service and the token", () => {
    expect(askUrlFromEnv({ ASK_MCP_URL: url, SMARTASS_TOKEN: "t" })).toBe(url);
    expect(askUrlFromEnv({ ASK_MCP_URL: url })).toBeNull();
    expect(askUrlFromEnv({ SMARTASS_TOKEN: "t" })).toBeNull();
  });
});

describe("askFetch", () => {
  it("names the caller and keeps the request's own headers", async () => {
    const base = vi.fn(async () => new Response());
    await askFetch("developer", { RIG_SESSION_ID: "s-abc" }, base as typeof fetch)("http://x", {
      headers: { accept: "text/event-stream" },
    });
    const headers = (base.mock.calls as unknown as [string, RequestInit][])[0][1].headers as Headers;
    expect(Object.fromEntries(headers)).toEqual({
      accept: "text/event-stream",
      "x-smartass-role": "developer",
      "x-smartass-session": "s-abc",
    });
  });
});
