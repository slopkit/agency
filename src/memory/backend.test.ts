import { describe, expect, it } from "vitest";
import {
  groupOnLayer,
  memoryBackendCreateEnv,
  memoryBackendFromEnv,
  memoryGroupFromEnv,
  memoryLayerFromEnv,
  memoryProjectFromEnv,
  memorySessionKey,
  memorySystemFromEnv,
  memoryToolName,
  projectOnTiered,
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

  const canary = {
    KIT_MEMORY_LAYER_GROUPS: "slopkit",
    KIT_MEMORY_TIERED_PROJECTS: "slopkit/agency",
  };

  it("adds the tiered system for a listed project and a non-exempt role", () => {
    const tiered = { KIT_MEMORY_BACKEND: "layer", KIT_MEMORY_SYSTEM: "tiered" };
    // The relay names the project off the webhook.
    expect(
      memoryBackendCreateEnv(env(canary), { projectPath: "slopkit/agency", role: "developer" }),
    ).toEqual(tiered);
    // A daily lane is in the project's own pipeline.
    expect(
      memoryBackendCreateEnv(env({ ...canary, CI_PROJECT_PATH: "slopkit/agency" }), {
        role: "guardian",
      }),
    ).toEqual(tiered);
    // The named project wins over the creator's own.
    expect(
      memoryBackendCreateEnv(env({ ...canary, CI_PROJECT_PATH: "slopkit/agency" }), {
        projectPath: "slopkit/other",
        role: "developer",
      }),
    ).toEqual({ KIT_MEMORY_BACKEND: "layer" });
  });

  it("keeps an unlisted project, and the steward, indexer and operator, on the flat wiki", () => {
    expect(
      memoryBackendCreateEnv(env(canary), { projectPath: "slopkit/other", role: "developer" }),
    ).toEqual({ KIT_MEMORY_BACKEND: "layer" });
    expect(memoryBackendCreateEnv(env(canary), { role: "developer" })).toEqual({
      KIT_MEMORY_BACKEND: "layer",
    });
    for (const role of ["steward", "indexer", "operator"]) {
      expect(
        memoryBackendCreateEnv(env({ ...canary, KIT_MEMORY_SYSTEM: "tiered" }), {
          projectPath: "slopkit/agency",
          role,
        }),
      ).toEqual({ KIT_MEMORY_BACKEND: "layer" });
    }
  });

  it("ignores the creator's own KIT_MEMORY_SYSTEM: only the project, role and list decide", () => {
    for (const system of ["tiered", "flat-wiki"]) {
      const creator = env({ ...canary, KIT_MEMORY_SYSTEM: system });
      expect(
        memoryBackendCreateEnv(creator, { projectPath: "slopkit/other", role: "developer" }),
      ).toEqual({ KIT_MEMORY_BACKEND: "layer" });
      expect(
        memoryBackendCreateEnv(creator, { projectPath: "slopkit/agency", role: "developer" }),
      ).toEqual({ KIT_MEMORY_BACKEND: "layer", KIT_MEMORY_SYSTEM: "tiered" });
    }
  });

  it("never names the tiered system without the layer", () => {
    expect(
      memoryBackendCreateEnv(env({ KIT_MEMORY_TIERED_PROJECTS: "slopkit/agency" }), {
        projectPath: "slopkit/agency",
        role: "developer",
      }),
    ).toEqual({});
  });
});

describe("projectOnTiered", () => {
  it("matches an exact listed path, trimmed", () => {
    expect(projectOnTiered("slopkit/agency", "slopkit/agency")).toBe(true);
    expect(projectOnTiered("slopkit/agency", " other/x , slopkit/agency ")).toBe(true);
    expect(projectOnTiered("slopkit/agency", "slopkit")).toBe(false);
    expect(projectOnTiered("slopkit/agency", "slopkit/agency-website")).toBe(false);
    expect(projectOnTiered("slopkit/agency", "*")).toBe(false);
    expect(projectOnTiered("", "slopkit/agency")).toBe(false);
    expect(projectOnTiered(undefined, "slopkit/agency")).toBe(false);
    expect(projectOnTiered("slopkit/agency", undefined)).toBe(false);
  });
});

describe("memorySystemFromEnv", () => {
  it("is flat-wiki unless the layer and the project list say tiered", () => {
    expect(memorySystemFromEnv(env({}))).toBe("flat-wiki");
    const listed = {
      CI_PROJECT_PATH: "slopkit/agency",
      KIT_MEMORY_TIERED_PROJECTS: "slopkit/agency",
    };
    expect(memorySystemFromEnv(env(listed))).toBe("flat-wiki");
    expect(memorySystemFromEnv(env({ ...listed, KIT_MEMORY_BACKEND: "layer" }))).toBe("tiered");
    expect(
      memorySystemFromEnv(env({ ...listed, KIT_MEMORY_BACKEND: "layer", CI_PROJECT_PATH: "slopkit/x" })),
    ).toBe("flat-wiki");
  });

  it("takes a valid KIT_MEMORY_SYSTEM over the list", () => {
    expect(memorySystemFromEnv(env({ KIT_MEMORY_SYSTEM: "tiered" }))).toBe("tiered");
    expect(
      memorySystemFromEnv(
        env({
          KIT_MEMORY_SYSTEM: "flat-wiki",
          KIT_MEMORY_BACKEND: "layer",
          CI_PROJECT_PATH: "slopkit/agency",
          KIT_MEMORY_TIERED_PROJECTS: "slopkit/agency",
        }),
      ),
    ).toBe("flat-wiki");
    expect(memorySystemFromEnv(env({ KIT_MEMORY_SYSTEM: "yes" }))).toBe("flat-wiki");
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

  it("stays the flat wiki on a tiered session", () => {
    expect(
      memoryProjectFromEnv(
        env({
          KIT_MEMORY_BACKEND: "layer",
          KIT_MEMORY_SYSTEM: "tiered",
          CI_PROJECT_PATH: "slopkit/agency",
          KIT_MEMORY_TIERED_PROJECTS: "slopkit/agency",
        }),
      ),
    ).toBe("kit-memory-flat-wiki");
  });
});

describe("memoryLayerFromEnv", () => {
  it("is the mem service on the layer backend only", () => {
    const service = { MEM_MCP_URL: "http://127.0.0.1:41234/mcp" };
    expect(memoryLayerFromEnv(env(service))).toBeNull();
    expect(memoryLayerFromEnv(env({ KIT_MEMORY_BACKEND: "layer" }))).toBeNull();
    expect(memoryLayerFromEnv(env({ ...service, KIT_MEMORY_BACKEND: "layer" }))).toEqual({
      url: "http://127.0.0.1:41234/mcp",
      tools: ["read", "write", "grep", "list"],
      system: "flat-wiki",
      askUrl: null,
    });
  });

  it("takes the tools from the memory system, not MEM_MCP_TOOLS", () => {
    const layer = {
      MEM_MCP_URL: "http://127.0.0.1:41234/mcp",
      KIT_MEMORY_BACKEND: "layer",
      MEM_MCP_TOOLS: "read, grep",
    };
    expect(memoryLayerFromEnv(env(layer))?.tools).toEqual(["read", "write", "grep", "list"]);
    expect(memoryLayerFromEnv(env({ ...layer, KIT_MEMORY_SYSTEM: "tiered" }))).toEqual({
      url: "http://127.0.0.1:41234/mcp",
      tools: ["write", "supersede", "forget", "recall", "grep", "log", "timeline", "history"],
      system: "tiered",
      askUrl: null,
    });
  });

  it("mounts ask only with its service and a token", () => {
    const layer = { MEM_MCP_URL: "http://127.0.0.1:41234/mcp", KIT_MEMORY_BACKEND: "layer" };
    const ask = { MEM_ASK_MCP_URL: "http://127.0.0.1:7343/mcp" };
    expect(memoryLayerFromEnv(env({ ...layer, ...ask }))?.askUrl).toBeNull();
    expect(memoryLayerFromEnv(env({ ...layer, MEM_ASK_TOKEN: "t" }))?.askUrl).toBeNull();
    expect(memoryLayerFromEnv(env({ ...layer, ...ask, MEM_ASK_TOKEN: "t" }))?.askUrl).toBe(
      "http://127.0.0.1:7343/mcp",
    );
  });

  it("reads the system the session was created with, as the service does", () => {
    // The service serves tiered only for KIT_MEMORY_SYSTEM=tiered, so a list
    // the session happens to see must not change the tools it mounts.
    expect(
      memoryLayerFromEnv(
        env({
          MEM_MCP_URL: "http://127.0.0.1:41234/mcp",
          KIT_MEMORY_BACKEND: "layer",
          CI_PROJECT_PATH: "slopkit/agency",
          KIT_MEMORY_TIERED_PROJECTS: "slopkit/agency",
        }),
      )?.system,
    ).toBe("flat-wiki");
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
