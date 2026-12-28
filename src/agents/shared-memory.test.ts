import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_MEMORY_TOOLS,
  INDEXER_MEMORY_TOOLS,
  memoryToolName,
  TIERED_MEMORY_TOOLS,
} from "../memory/backend.ts";
import { memoryTurn, setMemoryTurn, type MemoryCaller } from "../memory/layer.ts";
import { peekMemoryDigest } from "../memory/peek.ts";
import { ALL_KIT_ROLES } from "../roles.ts";
import { agentInstructions, mountAgentBase, resetWakeMarkers, sharedInstructionsForRole } from "./shared.ts";

/** The Flue hooks, recorded; persistent state lives in a map across mounts. */
const flue = vi.hoisted(() => ({
  starts: [] as Array<(ctx: unknown) => unknown>,
  mcp: [] as Array<Record<string, unknown>>,
  state: new Map<string, unknown>(),
}));

vi.mock("@flue/runtime", () => ({
  useAgentStart: (run: (ctx: unknown) => unknown) => {
    flue.starts.push(run);
  },
  useAgentFinish: () => {},
  useInitialData: () => ({ projectId: "12", mrIid: 7 }),
  useMcpConnection: (definition: Record<string, unknown>) => {
    flue.mcp.push(definition);
  },
  useModel: () => {},
  useSandbox: () => {},
  useSkill: () => {},
  useTool: () => {},
  usePersistentState: (key: string, initial: unknown) => {
    const read = () => (flue.state.has(key) ? flue.state.get(key) : initial);
    const set = (next: unknown) => {
      flue.state.set(
        key,
        typeof next === "function" ? (next as (previous: unknown) => unknown)(read()) : next,
      );
    };
    return [read(), set] as const;
  },
}));

vi.mock("@flue/runtime/node", () => ({
  local: (opts: unknown) => opts,
}));

vi.mock("../memory/run-timeline.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../memory/run-timeline.ts")>();
  return { ...actual, recordRunTimeline: async () => true };
});

// The built-in digest reads the wiki over the GitLab API; a unit test must not.
vi.mock("../memory/peek.ts", () => ({
  peekMemoryDigest: () => "## Built-in digest",
}));

async function withEnv<T>(
  vars: Record<string, string | undefined>,
  fn: () => Promise<T>,
): Promise<T> {
  const saved = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(vars)) {
    saved.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await fn();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

const quiet = {
  castMarker: async () => "cast" as const,
  readContext: () => undefined,
};

const LAYER_ENV = {
  KIT_MEMORY_BACKEND: "layer",
  KIT_MEMORY_SYSTEM: undefined,
  KIT_MEMORY_TIERED_PROJECTS: undefined,
  KIT_MEMORY_LAYER_GROUPS: undefined,
  MEM_MCP_URL: "http://127.0.0.1:41234/mcp",
  MEM_MCP_TOOLS: undefined,
  RIG_SESSION_ID: "s-abc",
};

const DIGEST = "You remember that:\n\n## Memory digest\n\nport 7443";

type Appended = { kind: string; type: string; body: string; tagName?: string };

/**
 * Flue's `RESERVED_SIGNAL_TYPES`, copied from
 * node_modules/@flue/runtime/dist/dispatch-nU3cIlT-.mjs:18-28 (the package
 * does not export it). `ctx.append` throws on these, so the test double does too.
 */
const RESERVED_SIGNAL_TYPES = new Set([
  "resources",
  "instructions",
  "environment",
  "stream_interrupted",
  "stream_continued",
  "submission_aborted",
  "submission_interrupted",
  "compaction",
  "memory",
]);

/** The validation `assertAppendMessage` (same file, :69-84) applies. */
function flueAppend(into: Appended[]) {
  return (message: Appended) => {
    if (message.kind !== "signal") throw new Error("[flue] append() only appends signals");
    if (!message.type) throw new Error("[flue] append() signal type must not be empty");
    if (RESERVED_SIGNAL_TYPES.has(message.type)) {
      throw new Error(
        `[flue] append() signal type "${message.type}" is framework-reserved vocabulary`,
      );
    }
    if (message.tagName !== undefined && !/^[A-Za-z_][A-Za-z0-9_.-]*$/.test(message.tagName)) {
      throw new Error("[flue] append() tagName invalid");
    }
    into.push(message);
  };
}

/** One wake: mount (a render), then run the start seam with a recording ctx. */
async function wake(
  fetchStartup: (...args: never[]) => Promise<string>,
  role: "developer" | "reviewer" = "developer",
) {
  const base = mountAgentBase(role, { ...quiet, fetchStartup: fetchStartup as never });
  const appended: Appended[] = [];
  const signal = new AbortController().signal;
  await flue.starts.at(-1)?.({ append: flueAppend(appended), signal });
  return { base, appended, signal };
}

beforeEach(() => {
  flue.starts.length = 0;
  flue.mcp.length = 0;
  flue.state.clear();
  setMemoryTurn(0);
  resetWakeMarkers();
});

describe("memory on the layer backend", () => {
  it("leaves the indexer's raw write unmounted and keeps the steward's", async () => {
    await withEnv(LAYER_ENV, async () => {
      mountAgentBase("indexer", { ...quiet, fetchStartup: async () => "" });
      expect(flue.mcp[0]).toMatchObject({
        name: "memory",
        tools: INDEXER_MEMORY_TOOLS,
      });
      expect(flue.mcp[0]?.tools).not.toContain("write");
    });
    flue.mcp.length = 0;
    await withEnv(LAYER_ENV, async () => {
      mountAgentBase("steward", { ...quiet, fetchStartup: async () => "" });
      expect(flue.mcp[0]?.tools).toContain("write");
    });
  });

  it("names the checked write tool in the indexer's instructions on both backends", async () => {
    await withEnv(LAYER_ENV, async () => {
      const base = mountAgentBase("indexer", {
        ...quiet,
        fetchStartup: async () => "",
      });
      expect(agentInstructions("blurb", base)).toContain("`mcp__memory__write`");
    });
    await withEnv(
      {
        ...LAYER_ENV,
        KIT_MEMORY_BACKEND: undefined,
        KIT_MEMORY_LAYER_GROUPS: undefined,
      },
      async () => {
        const base = mountAgentBase("indexer", {
          ...quiet,
          fetchStartup: async () => "",
        });
        expect(agentInstructions("blurb", base)).toContain("`memory_write`");
      },
    );
  });

  it("mounts the mem service with the caller's headers", async () => {
    await withEnv(LAYER_ENV, async () => {
      const seen: Headers[] = [];
      const real = globalThis.fetch;
      // `memoryFetch` binds the global fetch when the role mounts.
      globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
        seen.push(new Headers(init?.headers));
        return new Response("ok");
      }) as typeof fetch;
      try {
        mountAgentBase("developer", { ...quiet, fetchStartup: async () => "" });
        expect(flue.mcp).toHaveLength(1);
        expect(flue.mcp[0]).toMatchObject({
          name: "memory",
          url: "http://127.0.0.1:41234/mcp",
          tools: DEFAULT_MEMORY_TOOLS,
          optional: true,
        });
        setMemoryTurn(3);
        const mounted = flue.mcp[0]?.fetch as typeof fetch;
        await mounted("http://x/", {});
      } finally {
        globalThis.fetch = real;
      }
      expect(seen[0]?.get("x-mem-session")).toBe("s-abc");
      expect(seen[0]?.get("x-mem-role")).toBe("developer");
      expect(seen[0]?.get("x-mem-turn")).toBe("3");
    });
  });

  it("does not fetch at module load or mount, only in the start hook", async () => {
    await withEnv(LAYER_ENV, async () => {
      const fetchStartup = vi.fn(async () => DIGEST);
      mountAgentBase("developer", { ...quiet, fetchStartup });
      expect(fetchStartup).not.toHaveBeenCalled();
      await flue.starts[0]?.({ append: () => {}, signal: new AbortController().signal });
      expect(fetchStartup).toHaveBeenCalledTimes(1);
    });
  });

  it("injects the digest on the first wake, with the caller, the signal and the round", async () => {
    await withEnv(LAYER_ENV, async () => {
      const seen: Array<{ caller: MemoryCaller; turn: number; signal?: AbortSignal }> = [];
      const fetchStartup = async (
        _layer: unknown,
        caller: MemoryCaller,
        opts?: { signal?: AbortSignal },
      ) => {
        seen.push({ caller, turn: memoryTurn(), signal: opts?.signal });
        return DIGEST;
      };
      const { base, appended, signal } = await wake(fetchStartup);
      expect(base.memoryBackend).toBe("layer");
      expect(appended).toEqual([{ kind: "signal", type: "agency_memory", tagName: "memory", body: DIGEST }]);
      expect(seen).toEqual([
        { caller: { session: "s-abc", role: "developer" }, turn: 1, signal },
      ]);
    });
  });

  it("does not inject an unchanged digest again, and injects a changed one", async () => {
    await withEnv(LAYER_ENV, async () => {
      expect((await wake(async () => DIGEST)).appended).toHaveLength(1);
      expect((await wake(async () => DIGEST)).appended).toEqual([]);
      const changed = `${DIGEST}\nnew fact`;
      expect((await wake(async () => changed)).appended).toEqual([
        { kind: "signal", type: "agency_memory", tagName: "memory", body: changed },
      ]);
      expect((await wake(async () => changed)).appended).toEqual([]);
    });
  });

  it("persists a timeline-only change without appending it again", async () => {
    await withEnv(LAYER_ENV, async () => {
      const digest = (timeline: string) =>
        `## Memory digest\n\n### Shared index\n\nshared facts\n\n### Recent timeline\n\n${timeline}`;
      expect((await wake(async () => digest("- run 1"))).appended).toHaveLength(1);
      const first = digest("- run 1");
      const later = digest("- run 1\n- run 2");
      expect((await wake(async () => later)).appended).toEqual([]);
      // The instructions keep what the model was told, so they stay cached.
      expect(flue.state.get("memoryDigest")).toBe(first);
    });
  });

  it("renders the same instructions on every wake while the indexes hold", async () => {
    await withEnv(LAYER_ENV, async () => {
      const digest = (timeline: string) =>
        `## Memory digest\n\n### Shared index\n\nshared facts\n\n### Recent timeline\n\n${timeline}`;
      await wake(async () => digest("- run 1"));
      const render = () =>
        agentInstructions("blurb", mountAgentBase("developer", { ...quiet, fetchStartup: async () => "" }));
      const first = render();
      await wake(async () => digest("- run 1\n- run 2"));
      await wake(async () => digest("- run 1\n- run 2\n- run 3"));
      expect(render()).toBe(first);
    });
  });

  it("appends when the index part of the digest changes", async () => {
    await withEnv(LAYER_ENV, async () => {
      const digest = (shared: string, timeline: string) =>
        `## Memory digest\n\n### Shared index\n\n${shared}\n\n### Recent timeline\n\n${timeline}`;
      const first = digest("shared facts", "- run 1");
      await wake(async () => first);
      const render = () =>
        agentInstructions("blurb", mountAgentBase("developer", { ...quiet, fetchStartup: async () => "" }));
      const before = render();
      const changed = digest("shared facts\nnew fact", "- run 1");
      expect((await wake(async () => changed)).appended).toEqual([
        { kind: "signal", type: "agency_memory", tagName: "memory", body: changed },
      ]);
      // The posted digest stays frozen in the instructions, so the cached
      // prefix holds; the change reaches the model only as the new message.
      expect(flue.state.get("memoryDigest")).toBe(first);
      expect(render()).toBe(before);
    });
  });

  it("gives the first wake's fetch a minute", async () => {
    await withEnv(LAYER_ENV, async () => {
      const seen: Array<number | undefined> = [];
      await wake(async (_l: unknown, _c: unknown, opts?: { timeoutMs?: number }) => {
        seen.push(opts?.timeoutMs);
        return "";
      });
      expect(seen).toEqual([60_000]);
    });
  });

  it("injects nothing when the fetch fails, and keeps the last hash", async () => {
    await withEnv(LAYER_ENV, async () => {
      await wake(async () => DIGEST);
      // fetchMemoryStartup returns "" on failure; it never throws.
      expect((await wake(async () => "")).appended).toEqual([]);
      expect((await wake(async () => DIGEST)).appended).toEqual([]);
    });
  });

  it("keys the read log on the MR role when rig names no session", async () => {
    await withEnv({ ...LAYER_ENV, RIG_SESSION_ID: undefined }, async () => {
      const callers: MemoryCaller[] = [];
      await wake(async (_layer: unknown, caller: MemoryCaller) => {
        callers.push(caller);
        return "";
      }, "reviewer");
      expect(callers).toEqual([{ session: "agency-12-7-reviewer", role: "reviewer" }]);
    });
  });

  it("renders the persisted digest in the instructions, not the built-in one", async () => {
    await withEnv(LAYER_ENV, async () => {
      const before = mountAgentBase("developer", { ...quiet, fetchStartup: async () => DIGEST });
      expect(agentInstructions("blurb", before)).not.toContain("port 7443");
      await wake(async () => DIGEST);
      // The next render (turn 2, a later wake, after compaction) reads the state.
      const next = mountAgentBase("developer", { ...quiet, fetchStartup: async () => DIGEST });
      const text = agentInstructions("blurb", next);
      expect(text).toContain(DIGEST);
      expect(text).not.toContain("## Built-in digest");
      expect(text).toContain("`<memory>`");
      expect(text).toContain("`mcp__memory__read`");
      expect(text).not.toContain("`memory_read` /");
    });
  });

  it("keeps the last good digest when a later fetch fails", async () => {
    await withEnv(LAYER_ENV, async () => {
      await wake(async () => DIGEST);
      await wake(async () => "");
      const next = mountAgentBase("developer", { ...quiet, fetchStartup: async () => "" });
      expect(agentInstructions("blurb", next)).toContain(DIGEST);
    });
  });

  it("rejects a reserved signal type like Flue does", () => {
    const sink: Appended[] = [];
    expect(() => flueAppend(sink)({ kind: "signal", type: "memory", body: "x" })).toThrow(
      /framework-reserved/,
    );
  });
});

describe("memory on the tiered system", () => {
  const TIERED_ENV = { ...LAYER_ENV, KIT_MEMORY_SYSTEM: "tiered" };
  const NOTES = "You remember that:\n\n- deploys go through Push";

  it("mounts the tiered tools and renders the tiered rule", async () => {
    await withEnv(TIERED_ENV, async () => {
      const { base, appended } = await wake(async () => NOTES);
      expect(flue.mcp[0]).toMatchObject({ name: "memory", tools: TIERED_MEMORY_TOOLS });
      expect(base.memoryBackend).toBe("layer");
      expect(base.memorySystem).toBe("tiered");
      expect(appended).toEqual([
        { kind: "signal", type: "agency_memory", tagName: "memory", body: NOTES },
      ]);
      const next = mountAgentBase("developer", { ...quiet, fetchStartup: async () => NOTES });
      const text = agentInstructions("blurb", { ...next, projectPath: "slopkit/agency" });
      expect(text).toContain(NOTES);
      for (const tool of TIERED_MEMORY_TOOLS) {
        expect(text).toContain(`\`${memoryToolName(tool)}\``);
      }
      expect(text).not.toContain("`mcp__memory__read`");
      // The knowledge base is a flat-wiki page the tiered tools cannot read.
      expect(text).not.toContain("## Project knowledge");
    });
  });

  it("does not send the memory again when only the recent work changed", async () => {
    await withEnv(TIERED_ENV, async () => {
      const digest = (work: string) => `${NOTES}\n\nRecent work (oldest first):\n${work}`;
      expect((await wake(async () => digest("- 2026-12-19 10:00 janitor: one\n"))).appended).toHaveLength(1);
      const later = digest("- 2026-12-19 10:00 janitor: one\n- 2026-12-19 11:00 janitor: two\n");
      expect((await wake(async () => later)).appended).toEqual([]);
      expect(flue.state.get("memoryDigest")).toBe(digest("- 2026-12-19 10:00 janitor: one\n"));
    });
  });

  it("sends nothing while tier 0 is empty", async () => {
    await withEnv(TIERED_ENV, async () => {
      const { base, appended } = await wake(async () => "");
      expect(appended).toEqual([]);
      expect(agentInstructions("blurb", base)).not.toContain("You remember that:\n");
    });
  });

  it("keeps the project knowledge block on the flat wiki", async () => {
    await withEnv(LAYER_ENV, async () => {
      const { base } = await wake(async () => "");
      expect(base.memorySystem).toBe("flat-wiki");
      expect(
        agentInstructions("blurb", { ...base, projectPath: "slopkit/agency" }),
      ).toContain("## Project knowledge");
    });
  });
});

describe("memory on the builtin backend", () => {
  for (const backend of [undefined, "builtin"]) {
    it(`mounts nothing new and keeps the built-in digest and rules (${backend ?? "unset"})`, async () => {
      await withEnv(
        { ...LAYER_ENV, KIT_MEMORY_BACKEND: backend, KIT_MEMORY_LAYER_GROUPS: undefined },
        async () => {
          const fetchStartup = vi.fn(async () => "never");
          const { base, appended } = await wake(fetchStartup);
          expect(base.memoryBackend).toBe("builtin");
          expect(flue.mcp).toEqual([]);
          expect(appended).toEqual([]);
          expect(fetchStartup).not.toHaveBeenCalled();
          expect(flue.state.has("memoryDigestHash")).toBe(false);
          // The first built-in digest is frozen for the session's later renders.
          expect(flue.state.get("memoryDigest")).toBe(peekMemoryDigest("developer"));
          const text = agentInstructions("blurb", base);
          expect(text).toContain("## Built-in digest");
          expect(text).toContain("use `memory_read`");
          expect(text).not.toContain("mcp__memory__");
          expect(text).toBe(agentInstructions("blurb", { ...base, memoryBackend: undefined }));
          expect(sharedInstructionsForRole("developer", "builtin")).toBe(
            sharedInstructionsForRole("developer"),
          );
        },
      );
    });
  }
});

describe("memory on a GitHub session", () => {
  it("names no builtin wiki tool and drops its digest and knowledge page", async () => {
    await withEnv(
      {
        ...LAYER_ENV,
        KIT_FORGE: "github",
        KIT_MEMORY_BACKEND: undefined,
        KIT_MEMORY_LAYER_GROUPS: undefined,
        KIT_MEMORY_GROUP: undefined,
      },
      async () => {
        const { base } = await wake(vi.fn(async () => "never"));
        expect(base.memoryBackend).toBe("builtin");
        const text = agentInstructions("blurb", { ...base, projectPath: "acme/app" });
        // `memory_read` resolves a GitLab group, which 404s from a GitHub
        // session on every wake.
        expect(text).not.toContain("memory_read");
        expect(text).not.toContain("memory_project_list");
        expect(text).not.toContain("## Built-in digest");
        expect(text).not.toContain("## Project knowledge");
        expect(text).toContain("no group memory here yet");
      },
    );
  });

  it("names the builtin tools once the relay names the org's agency-memory", async () => {
    await withEnv(
      {
        ...LAYER_ENV,
        KIT_FORGE: "github",
        KIT_MEMORY_BACKEND: undefined,
        KIT_MEMORY_LAYER_GROUPS: undefined,
        KIT_MEMORY_GROUP: "acme",
      },
      async () => {
        const { base } = await wake(vi.fn(async () => "never"));
        const text = agentInstructions("blurb", { ...base, projectPath: "acme/app" });
        expect(text).toContain("memory_read");
        expect(text).not.toContain("no group memory here yet");
      },
    );
  });

  it("keeps the layer's rule when the session mounts mem", async () => {
    await withEnv({ ...LAYER_ENV, KIT_FORGE: "github" }, async () => {
      const { base } = await wake(async () => "");
      expect(base.memoryBackend).toBe("layer");
      expect(agentInstructions("blurb", base)).toContain(memoryToolName("read"));
    });
  });
});

describe("the docs' ask", () => {
  const ASK_ENV = { ASK_MCP_URL: "http://127.0.0.1:41235/mcp", SMARTASS_TOKEN: "t" };

  it("is mounted and explained on the built-in memory too", async () => {
    await withEnv({ ...LAYER_ENV, ...ASK_ENV, KIT_MEMORY_BACKEND: undefined }, async () => {
      mountAgentBase("developer", quiet);
      expect(flue.mcp).toHaveLength(1);
      expect(flue.mcp[0]).toMatchObject({
        name: "ask",
        url: "http://127.0.0.1:41235/mcp",
        tools: ["ask"],
        optional: true,
      });
      expect(agentInstructions("Blurb")).toContain("`mcp__ask__ask`");
    });
  });

  it("is neither without the token", async () => {
    await withEnv({ ...LAYER_ENV, ...ASK_ENV, SMARTASS_TOKEN: undefined }, async () => {
      mountAgentBase("developer", { ...quiet, fetchStartup: async () => "" });
      expect(flue.mcp.map((server) => server.name)).toEqual(["memory"]);
      expect(agentInstructions("Blurb")).not.toContain("mcp__ask__ask");
    });
  });
});

describe("the note rule", () => {
  it("reaches every role, whichever forge tools it writes notes with", () => {
    for (const role of ALL_KIT_ROLES) {
      expect(sharedInstructionsForRole(role)).toContain(
        "one sentence is the whole note",
      );
    }
  });
});

describe("sharedInstructionsForRole on the layer", () => {
  it("names every mem tool as Flue mounts it and maps the skills' names", () => {
    const text = sharedInstructionsForRole("developer", "layer");
    for (const tool of DEFAULT_MEMORY_TOOLS) {
      expect(text).toContain(`\`${memoryToolName(tool)}\``);
    }
    expect(text).toContain("`memory_project_list`");
    expect(text).toContain("`shared/projects/index.md`");
  });

  it("adds the ask rule only when the layer mounts ask", () => {
    const plain = sharedInstructionsForRole("developer", "layer");
    expect(plain).not.toContain("mcp__memory-ask__ask");
    for (const system of ["flat-wiki", "tiered"] as const) {
      const text = sharedInstructionsForRole("developer", "layer", system, true);
      expect(text).toContain("`mcp__memory-ask__ask`");
      expect(text).toContain("does not see your role's own pages");
    }
    expect(sharedInstructionsForRole("developer", "builtin", "flat-wiki", true)).not.toContain(
      "mcp__memory-ask__ask",
    );
  });

  it("maps the skills' names onto the tiered tools and says what a note is", () => {
    const text = sharedInstructionsForRole("developer", "layer", "tiered");
    for (const tool of TIERED_MEMORY_TOOLS) {
      expect(text).toContain(`\`${memoryToolName(tool)}\``);
    }
    for (const old of ["memory_read", "memory_grep", "memory_list", "memory_write"]) {
      expect(text).toContain(`\`${old}\``);
    }
    expect(text).toContain("300 tokens");
    expect(text).toContain("`[[id]]`");
    expect(text).toContain("`hint`");
    // mem's own guidance: find the note first and update it by id.
    expect(text).toContain("Before you answer from memory or write");
    expect(text).toContain("passing its `id` instead of writing a duplicate");
    expect(text).toContain(`\`${memoryToolName("history")}\` (\`pattern\`)`);
    // Progress goes to the timeline, and a skill's daily page with it.
    expect(text).toContain(`\`${memoryToolName("log")}\` (\`entry\`)`);
    expect(text).toContain("never in a note");
    expect(text).toContain(`\`daily/<date>.md\`, call \`${memoryToolName("log")}\``);
    expect(text).not.toContain("Timeline entries are written automatically");
    expect(text).not.toContain("`mcp__memory__read`");
    expect(sharedInstructionsForRole("developer", "layer")).toBe(
      sharedInstructionsForRole("developer", "layer", "flat-wiki"),
    );
    // The system only matters on the layer.
    expect(sharedInstructionsForRole("developer", "builtin", "tiered")).toBe(
      sharedInstructionsForRole("developer"),
    );
  });

  it("keeps the role carve-outs", () => {
    expect(sharedInstructionsForRole("steward", "layer")).toContain("`glab mr note`");
    expect(sharedInstructionsForRole("steward", "layer")).toContain("`mcp__memory__write`");
  });
});
