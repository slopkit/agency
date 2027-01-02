import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { ALL_AGENT_ROLES } from "../gitlab/labels.ts";
import * as v from "valibot";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ALL_KIT_ROLES } from "../roles.ts";
import type { WakeMarkerOutcome, WakeMarkerPlan } from "../relay/wake-markers.ts";
import { WAKE_MARKERS } from "../relay/wake-markers.ts";
import {
  agentInstructions,
  guardianInitialDataSchema,
  janitorInitialDataSchema,
  mountAgentBase,
  resetWakeMarkers,
  resolveJanitorMode,
  stewardInitialDataSchema,
  toolContextFromEnv,
  useFeedbackSkill,
} from "./shared.ts";
import { withEnv } from "./fixtures/with-env.ts";

/**
 * The run seams, captured instead of executed: the real runtime owns when a
 * hook fires, and this suite owns what the callback does.
 */
const flue = vi.hoisted(() => ({
  starts: [] as Array<() => unknown>,
  finishes: [] as Array<() => Promise<void> | void>,
  initial: undefined as Record<string, unknown> | undefined,
  sandboxes: [] as Array<{ env?: Record<string, string | undefined> }>,
}));

vi.mock("@flue/runtime", () => ({
  useAgentStart: (run: () => unknown) => {
    flue.starts.push(run);
  },
  useAgentFinish: (run: () => Promise<void> | void) => {
    flue.finishes.push(run);
  },
  useInitialData: () => flue.initial,
  useMcpConnection: () => {},
  useModel: () => {},
  useSandbox: (sandbox: { env?: Record<string, string | undefined> }) => {
    flue.sandboxes.push(sandbox);
  },
  useSkill: () => {},
  useTool: () => {},
  usePersistentState: (_key: string, initial: unknown) => {
    let value = initial;
    const set = (next: unknown) => {
      value = typeof next === "function"
        ? (next as (previous: unknown) => unknown)(value)
        : next;
    };
    return [value, set] as const;
  },
}));

vi.mock("@flue/runtime/node", () => ({
  local: (opts: unknown) => opts,
}));

// The finish seam also writes the role timeline; a unit test must not reach for
// the wiki, and `timelineEnv` stays real because the marker body does not use it.
vi.mock("../memory/run-timeline.ts", async (importOriginal) => {
  const actual = await importOriginal<
    typeof import("../memory/run-timeline.ts")
  >();
  return { ...actual, recordRunTimeline: async () => true };
});

describe("stewardInitialDataSchema", () => {
  it("accepts a daily event", () => {
    const parsed = v.parse(stewardInitialDataSchema, {
      projectId: "1", role: "steward", date: "2026-10-03", mode: "daily",
    });
    expect(parsed.mode).toBe("daily");
  });
  it("accepts a mention event with MR context", () => {
    const parsed = v.parse(stewardInitialDataSchema, {
      projectId: "1", role: "steward", date: "2026-10-03", mode: "mention",
      mentionProjectId: "99", mentionProjectPath: "slopkit/child",
      mrIid: 7, mrId: 900, noteId: 12, author: "alice",
    });
    expect(parsed.mrIid).toBe(7);
    expect(parsed.mentionProjectId).toBe("99");
    expect(parsed.mentionProjectPath).toBe("slopkit/child");
  });
});

describe("guardianInitialDataSchema", () => {
  it("accepts a daily event", () => {
    const p = v.parse(guardianInitialDataSchema, { projectId: "12", role: "guardian", date: "2026-10-04", mode: "daily" });
    expect(p.mode).toBe("daily");
  });
  it("accepts a merge event with mr context", () => {
    const p = v.parse(guardianInitialDataSchema, { projectId: "12", role: "guardian", mrIid: 9 });
    expect(p.mrIid).toBe(9);
  });
  it("accepts the relay's generic agent wake and keeps its MR", () => {
    // The relay sends `mode: "agent"` on every MR wake, including the new
    // red-pipeline one. Dropping it on parse would lose `mrIid` and hand the
    // guardian the daily briefing on a protector MR.
    const p = v.parse(guardianInitialDataSchema, {
      projectId: "12",
      role: "guardian",
      mrIid: 9,
      mode: "agent",
    });
    expect(p.mode).toBe("agent");
    expect(p.mrIid).toBe(9);
  });
});

describe("janitorInitialDataSchema", () => {
  it("accepts a survey with no MR", () => {
    const p = v.parse(janitorInitialDataSchema, {
      projectId: "12",
      role: "janitor",
      date: "2026-11-09",
      mode: "survey",
      focus: "src/relay",
    });
    expect(p.mode).toBe("survey");
    expect(p.focus).toBe("src/relay");
    expect(p.mrIid).toBeUndefined();
  });
  it("accepts a mention with MR context", () => {
    const p = v.parse(janitorInitialDataSchema, {
      projectId: "12",
      role: "janitor",
      mrIid: 9,
      mode: "mention",
      noteBody: "clean up this module",
      author: "alice",
    });
    expect(p.mrIid).toBe(9);
    expect(p.noteBody).toContain("clean up");
  });
  it("accepts the relay's generic agent mode", () => {
    const p = v.parse(janitorInitialDataSchema, {
      projectId: "12",
      role: "janitor",
      mrIid: 9,
      mode: "agent",
    });
    expect(p.mode).toBe("agent");
  });
});

describe("resolveJanitorMode", () => {
  it("honours explicit survey and mr modes", () => {
    expect(resolveJanitorMode({ mode: "survey" }, 0)).toBe("survey");
    expect(resolveJanitorMode({ mode: "survey" }, 9)).toBe("survey");
    expect(resolveJanitorMode({ mode: "mr" }, 9)).toBe("mr");
  });
  it("reads a relay mention from the note body or author", () => {
    expect(resolveJanitorMode({ mode: "agent", noteBody: "x" }, 9)).toBe(
      "mention",
    );
    expect(resolveJanitorMode({ mode: "agent", author: "alice" }, 9)).toBe(
      "mention",
    );
    expect(resolveJanitorMode({ mode: "mention" }, 9)).toBe("mention");
  });
  it("reads a label wake as the state lane and no MR as a survey", () => {
    expect(resolveJanitorMode({ mode: "agent" }, 9)).toBe("mr");
    expect(resolveJanitorMode({}, 0)).toBe("survey");
  });
});

describe("toolContextFromEnv api url", () => {
  it("prefers GITLAB_HOST over an inherited CI_API_V4_URL", async () => {
    const saved = {
      GITLAB_TOKEN: process.env.GITLAB_TOKEN,
      GITLAB_HOST: process.env.GITLAB_HOST,
      CI_API_V4_URL: process.env.CI_API_V4_URL,
    };
    process.env.GITLAB_TOKEN = "t";
    process.env.GITLAB_HOST = "gitlab.techtailors.net";
    process.env.CI_API_V4_URL = "https://gitlab.com/api/v4";
    const urls: string[] = [];
    const prevFetch = globalThis.fetch;
    globalThis.fetch = (async (url: string) => {
      urls.push(String(url));
      return new Response(JSON.stringify({ labels: [] }), { status: 200 });
    }) as typeof fetch;
    try {
      const ctx = toolContextFromEnv("developer", {
        projectId: "1",
        mrIid: 2,
      });
      await ctx.getCurrentLabels();
    } finally {
      globalThis.fetch = prevFetch;
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
    expect(urls[0]?.startsWith("https://gitlab.techtailors.net/api/v4/"))
      .toBe(true);
    expect(urls.some((u) => u.includes("gitlab.com"))).toBe(false);
  });
});

describe("announcement rule", () => {
  const ANCHOR = "Say what you are starting, once:";
  const ROLES = [...ALL_AGENT_ROLES, "steward"] as const;

  function occurrences(text: string, needle: string): number {
    return text.split(needle).length - 1;
  }

  it("is stated once in the shared block every role inherits", () => {
    for (const role of ROLES) {
      const text = agentInstructions("blurb", { role });
      expect(occurrences(text, ANCHOR), role).toBe(1);
      expect(text).toContain("When the wake asks nothing of this role");
      expect(text).toMatch(/One per wake[.:]/);
    }
  });

  it("names the mounted tool for the MR roles and glab for the steward", () => {
    const developer = agentInstructions("blurb", { role: "developer",
    });
    expect(developer).toContain("call `mr_announce`");
    expect(developer).toContain("when this wake will change something");
    const steward = agentInstructions("blurb", { role: "steward",
    });
    expect(steward).toContain("`glab mr note`");
    expect(steward).not.toContain("`mr_announce`");
    // The steward daily run has no MR to announce on, so the wording is scoped
    // to a wake that names one.
    expect(steward).toContain("a daily run names no MR");
  });

  it("is not restated by any role blurb", () => {
    const dir = "src/agents";
    for (const file of readdirSync(dir)) {
      if (!file.endsWith(".ts") || file.endsWith(".test.ts")) continue;
      if (file === "shared.ts") continue;
      const source = readFileSync(join(dir, file), "utf8");
      expect(source, file).not.toContain(ANCHOR);
      expect(source, file).not.toContain("mr_announce");
    }
  });
});


describe("agentInstructions glab policy", () => {
  it("gives the steward a read/reply carve-out", () => {
    const text = agentInstructions("blurb", { role: "steward",
    });
    expect(text).toContain(
      "You MAY use `glab` for reads and to reply on MRs (`glab mr note`)",
    );
    expect(text).not.toContain("Do not run unrestricted");
  });

  it("keeps the mounted-tools-only rule for the MR roles", () => {
    const text = agentInstructions("blurb", { role: "developer",
    });
    expect(text).toContain("Do not run unrestricted");
    expect(text).not.toContain("You MAY use `glab` for reads");
  });

  it("gives the janitor its own refactor merge lane", () => {
    const text = agentInstructions("blurb", { role: "janitor",
    });
    expect(text).toContain("You merge only `kit::refactor` MRs");
    expect(text).not.toContain("No human approval is involved");
  });

  it("tells the MR roles human input is only for questions", () => {
    const text = agentInstructions("blurb", { role: "developer",
    });
    expect(text).toContain("call `mr_ask_human`");
    expect(text).toContain("human::question");
    expect(text).not.toContain("human::approved");
  });

  it("tells every role to restart a failed check itself before it asks", () => {
    for (const role of [...ALL_AGENT_ROLES, "steward"] as const) {
      expect(agentInstructions("blurb", { role }), role).toContain(
        "When a check fails for a reason your change did not cause, restart it yourself, at most twice, before you ask.",
      );
    }
  });
});

describe("the layer variables a role's shell gets", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function shellEnv(role: (typeof ALL_KIT_ROLES)[number]) {
    flue.sandboxes.length = 0;
    mountAgentBase(role);
    return flue.sandboxes[0]?.env ?? {};
  }

  it("gives the Hunt token and SDK to the tester alone", () => {
    vi.stubEnv("HUNT_TOKEN", "hunt-test");
    vi.stubEnv("HUNT_SDK", "/nix/store/x-hunt-sdk");
    for (const name of ["HUNT_TOKEN", "HUNT_SDK"]) {
      expect(ALL_KIT_ROLES.filter((role) => shellEnv(role)[name] !== undefined))
        .toEqual(["tester"]);
    }
    expect(shellEnv("tester").HUNT_TOKEN).toBe("hunt-test");
    expect(shellEnv("tester").HUNT_SDK).toBe("/nix/store/x-hunt-sdk");
  });

  it("gives the OpenRouter key to the developer and the tester, who record demo runs", () => {
    vi.stubEnv("OPENROUTER_API_KEY", "sk-or-test");
    const holders = ALL_KIT_ROLES.filter(
      (role) => shellEnv(role).OPENROUTER_API_KEY !== undefined,
    );
    expect([...holders].sort()).toEqual(["developer", "tester"]);
    expect(shellEnv("developer").OPENROUTER_API_KEY).toBe("sk-or-test");
  });

  it("gives the cache token, the bot's git config and the GitLab host to every role", () => {
    vi.stubEnv("GITLAB_HOST", "gitlab.example.com");
    vi.stubEnv("MBX_CACHE_TOKEN", "mbx-test");
    vi.stubEnv("GIT_CONFIG_SYSTEM", "/nix/store/x-gitconfig");
    for (const role of ALL_KIT_ROLES) {
      expect(shellEnv(role).MBX_CACHE_TOKEN, role).toBe("mbx-test");
      expect(shellEnv(role).GIT_CONFIG_SYSTEM, role).toBe("/nix/store/x-gitconfig");
      expect(shellEnv(role).GITLAB_HOST, role).toBe("gitlab.example.com");
    }
  });

  it("leaves a variable unset, not empty, when the session has none", () => {
    vi.stubEnv("OPENROUTER_API_KEY", undefined);
    expect(shellEnv("developer").OPENROUTER_API_KEY).toBeUndefined();
    vi.stubEnv("OPENROUTER_API_KEY", "");
    expect(shellEnv("tester").OPENROUTER_API_KEY).toBeUndefined();
  });
});

describe("run-hook wake markers", () => {
  // The plan carries the session's own PAT from GITLAB_TOKEN and drops a ✅
  // without one, so these tests must supply the env instead of inheriting
  // whatever the pipeline happens to export. A protected group GITLAB_TOKEN
  // exists on the default branch and nowhere else, which made the suite green
  // on main and red on every merge request until the env was pinned here.
  const savedEnv = {
    GITLAB_TOKEN: process.env.GITLAB_TOKEN,
    CI_PROJECT_ID: process.env.CI_PROJECT_ID,
  };
  beforeEach(() => {
    process.env.GITLAB_TOKEN = "role-token";
    process.env.CI_PROJECT_ID = process.env.CI_PROJECT_ID || "1";
    flue.starts.length = 0;
    flue.finishes.length = 0;
    flue.initial = undefined;
    resetWakeMarkers();
  });
  afterAll(() => {
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  function mount(role: (typeof ALL_KIT_ROLES)[number], opts: {
    castMarker?: (plan: WakeMarkerPlan) => Promise<WakeMarkerOutcome>;
    readContext?: () => Record<string, unknown> | undefined;
  } = {}) {
    mountAgentBase(role, opts);
    const start = flue.starts[0];
    const finish = flue.finishes[0];
    if (!start || !finish) throw new Error("both seams must be mounted");
    return { start, finish };
  }

  it("mounts both seams once for every role", () => {
    for (const role of ALL_KIT_ROLES) {
      flue.starts.length = 0;
      flue.finishes.length = 0;
      mountAgentBase(role);
      expect(flue.starts, role).toHaveLength(1);
      expect(flue.finishes, role).toHaveLength(1);
    }
  });

  it("marks the comment the wake came from, and its own on the next mention", async () => {
    const plans: WakeMarkerPlan[] = [];
    let turn: Record<string, unknown> = {
      mrIid: 3,
      noteId: 9001,
      wakeExpectsReply: true,
    };
    const { start, finish } = mount("developer", {
      castMarker: async (plan) => {
        plans.push(plan);
        return "cast";
      },
      readContext: () => turn,
    });

    await start();
    await finish();
    turn = { ...turn, noteId: 9002 };
    await start();
    await finish();

    expect(plans.map((p) => `${p.moment}:${markerId(p)}`)).toEqual([
      "start:comment:9001",
      "finish:comment:9001",
      "start:comment:9002",
      "finish:comment:9002",
    ]);
    expect(plans.map((p) => WAKE_MARKERS[p.moment])).toEqual([
      "eyes",
      "white_check_mark",
      "eyes",
      "white_check_mark",
    ]);
  });

  it("marks the MR when the wake carried no comment", async () => {
    const plans: WakeMarkerPlan[] = [];
    const { start, finish } = mount("developer", {
      castMarker: async (plan) => {
        plans.push(plan);
        return "cast";
      },
      readContext: () => ({ mrIid: 3, noteId: null, wakeExpectsReply: true }),
    });
    await start();
    await finish();
    expect(plans.map(markerId)).toEqual(["merge_request", "merge_request"]);
  });

  it("falls back to the creation seed when the session context is unreadable", async () => {
    flue.initial = { projectId: "42", mrIid: 3, noteId: 9003 };
    const plans: WakeMarkerPlan[] = [];
    const { start } = mount("developer", {
      castMarker: async (plan) => {
        plans.push(plan);
        return "cast";
      },
      readContext: () => undefined,
    });
    await start();
    expect(markerId(plans[0]!)).toBe("comment:9003");
  });

  it("casts nothing for a wake that expects no reply", async () => {
    const plans: WakeMarkerPlan[] = [];
    const { start, finish } = mount("documenter", {
      castMarker: async (plan) => {
        plans.push(plan);
        return "cast";
      },
      readContext: () => ({ mrIid: 3, noteId: 9001, wakeExpectsReply: false }),
    });
    await start();
    await finish();
    expect(plans).toHaveLength(1);
    expect(plans[0]?.skip).toBe("wake-expects-no-reply");
  });

  it("keeps both seams alive when the marker body throws", async () => {
    const { start, finish } = mount("developer", {
      castMarker: async () => {
        throw new Error("gitlab down");
      },
      readContext: () => ({ mrIid: 3, noteId: 9001, wakeExpectsReply: true }),
    });
    const logged = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      expect(() => start()).not.toThrow();
      await expect(finish()).resolves.toBeUndefined();
      expect(logged.mock.calls.flat().join("\n")).toContain("outcome=failed");
    } finally {
      logged.mockRestore();
    }
  });

  it("attempts one ✅ when a finish seam fires twice", async () => {
    const plans: WakeMarkerPlan[] = [];
    const { start, finish } = mount("developer", {
      castMarker: async (plan) => {
        plans.push(plan);
        return "cast";
      },
      readContext: () => ({ mrIid: 3, noteId: 9001, wakeExpectsReply: true }),
    });
    await start();
    await finish();
    await finish();
    expect(plans.filter((p) => p.moment === "finish")).toHaveLength(1);
  });

  it("casts nothing without the role's own token, even when a fallback exists", async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    const logged = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      await withEnv({
        GITLAB_TOKEN: "",
        GITLAB_GROUP_ACCESS_TOKEN: "glpat-group",
        CI_PROJECT_ID: "42",
        CI_MERGE_REQUEST_IID: "3",
      }, async () => {
        const { start, finish } = mount("developer", {
          readContext: () => ({ mrIid: 3, noteId: 9001, wakeExpectsReply: true }),
        });
        await start();
        await finish();
      });
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(logged.mock.calls.flat().join("\n")).toContain(
        "outcome=skipped reason=no-role-token",
      );
    } finally {
      logged.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});

/** The target in the log's own terms, for readable table assertions. */
function markerId(plan: WakeMarkerPlan): string {
  if (!plan.target) return "none";
  return plan.target.kind === "comment"
    ? `comment:${plan.target.noteId}`
    : "merge_request";
}

describe("slopkit feedback", () => {
  const saved = process.env.MOB_API_KEY;
  afterAll(() => {
    if (saved === undefined) delete process.env.MOB_API_KEY;
    else process.env.MOB_API_KEY = saved;
  });

  it("asks an opted-in session for feedback, and no other", () => {
    delete process.env.MOB_API_KEY;
    expect(agentInstructions("You are X.")).not.toContain("slopkit-feedback");
    expect(useFeedbackSkill({})).toBe(false);
    process.env.MOB_API_KEY = "mob";
    expect(agentInstructions("You are X.")).toContain("`slopkit-feedback`");
  });
});
