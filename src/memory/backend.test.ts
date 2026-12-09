import { describe, expect, it } from "vitest";
import {
  groupOnLayer,
  memoryBackendCreateEnv,
  memoryBackendFromEnv,
  memoryGroupFromEnv,
  memoryLayerFromEnv,
  memoryProjectFromEnv,
  memorySessionKey,
  memoryToolName,
} from "./backend.ts";

const env = (values: Record<string, string | undefined>) =>
  values as NodeJS.ProcessEnv;

describe("groupOnLayer", () => {
  it("matches a listed group, trims, and takes * for every group", () => {
    expect(groupOnLayer("slopkit", "slopkit")).toBe(true);
    expect(groupOnLayer("slopkit", " other , slopkit ")).toBe(true);
    expect(groupOnLayer("slopkit", "other")).toBe(false);
    expect(groupOnLayer("slopkit", "slopkit/sub")).toBe(false);
    expect(groupOnLayer("anything", "*")).toBe(true);
    expect(groupOnLayer("slopkit", "")).toBe(false);
    expect(groupOnLayer("slopkit", undefined)).toBe(false);
  });
});

describe("memoryBackendFromEnv", () => {
  it("is builtin unless the flag lists the group", () => {
    expect(memoryBackendFromEnv(env({}))).toBe("builtin");
    expect(memoryBackendFromEnv(env({ KIT_MEMORY_LAYER_GROUPS: "other" }))).toBe("builtin");
  });

  it("falls back to the slopkit group when the env names none (the relay)", () => {
    expect(memoryBackendFromEnv(env({ KIT_MEMORY_LAYER_GROUPS: "slopkit" }))).toBe("layer");
  });

  it("uses the group the shared rule resolves", () => {
    const groups = { KIT_MEMORY_LAYER_GROUPS: "team" };
    expect(memoryBackendFromEnv(env({ ...groups, KIT_MEMORY_GROUP: "team" }))).toBe("layer");
    expect(memoryBackendFromEnv(env({ ...groups, CI_PROJECT_NAMESPACE: "team" }))).toBe("layer");
    expect(memoryBackendFromEnv(env({ ...groups, KIT_MEMORY_GROUP: "slopkit" }))).toBe("builtin");
  });

  it("lets a session's own KIT_MEMORY_BACKEND win, and ignores other values", () => {
    expect(memoryBackendFromEnv(env({ KIT_MEMORY_BACKEND: "layer" }))).toBe("layer");
    expect(
      memoryBackendFromEnv(env({ KIT_MEMORY_BACKEND: "builtin", KIT_MEMORY_LAYER_GROUPS: "*" })),
    ).toBe("builtin");
    expect(memoryBackendFromEnv(env({ KIT_MEMORY_BACKEND: "yes" }))).toBe("builtin");
  });
});

describe("memoryBackendCreateEnv", () => {
  it("names the backend only for the layer", () => {
    expect(memoryBackendCreateEnv(env({ KIT_MEMORY_LAYER_GROUPS: "*" }))).toEqual({
      KIT_MEMORY_BACKEND: "layer",
    });
    expect(memoryBackendCreateEnv(env({}))).toEqual({});
  });
});

describe("memoryProjectFromEnv", () => {
  it("follows the backend unless KIT_MEMORY_PROJECT says otherwise", () => {
    expect(memoryProjectFromEnv(env({}))).toBe("kit-memory");
    expect(memoryProjectFromEnv(env({ KIT_MEMORY_BACKEND: "layer" }))).toBe("kit-memory-flat-wiki");
    expect(
      memoryProjectFromEnv(env({ KIT_MEMORY_BACKEND: "layer", KIT_MEMORY_PROJECT: "wiki" })),
    ).toBe("wiki");
  });
});

describe("memoryLayerFromEnv", () => {
  it("is the mem service on the layer backend only", () => {
    const service = { MEM_MCP_URL: "http://127.0.0.1:41234/mcp" };
    expect(memoryLayerFromEnv(env(service))).toBeNull();
    expect(memoryLayerFromEnv(env({ KIT_MEMORY_BACKEND: "layer" }))).toBeNull();
    expect(memoryLayerFromEnv(env({ ...service, KIT_MEMORY_BACKEND: "layer" }))).toEqual({
      url: "http://127.0.0.1:41234/mcp",
      tools: ["read", "write", "search", "list"],
    });
    expect(
      memoryLayerFromEnv(
        env({ ...service, KIT_MEMORY_BACKEND: "layer", MEM_MCP_TOOLS: "read, search" }),
      )?.tools,
    ).toEqual(["read", "search"]);
  });
});

describe("memoryToolName", () => {
  it("is Flue's adapted MCP tool name", () => {
    expect(memoryToolName("read")).toBe("mcp__memory__read");
  });
});

describe("memorySessionKey", () => {
  it("is the rig session when the runtime names it, else one per MR role", () => {
    const at = { projectId: "12", mrIid: 7, role: "developer" };
    expect(memorySessionKey({ ...at, env: env({ RIG_SESSION_ID: "s-abc" }) })).toBe("s-abc");
    expect(memorySessionKey({ ...at, env: env({}) })).toBe("agency-12-7-developer");
  });
});

describe("memoryGroupFromEnv", () => {
  it("keeps the shared rule: KIT_MEMORY_GROUP, CI_PROJECT_NAMESPACE, dirname of CI_PROJECT_PATH", () => {
    expect(memoryGroupFromEnv(env({ KIT_MEMORY_GROUP: "a", CI_PROJECT_NAMESPACE: "b" }))).toBe("a");
    expect(memoryGroupFromEnv(env({ CI_PROJECT_NAMESPACE: "b" }))).toBe("b");
    expect(memoryGroupFromEnv(env({ CI_PROJECT_PATH: "g/sub/p" }))).toBe("g/sub");
    expect(memoryGroupFromEnv(env({}))).toBe("");
  });
});
