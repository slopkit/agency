import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { ALL_AGENT_ROLES } from "../gitlab/labels.ts";
import {
  agentInstructions,
  guardianInitialDataSchema,
  janitorInitialDataSchema,
  resolveJanitorMode,
  stewardInitialDataSchema,
  toolContextFromEnv,
} from "./shared.ts";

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

describe("agentInstructions glab policy", () => {
  it("gives the steward a read/reply carve-out", () => {
    const text = agentInstructions("blurb", {
      round: 1,
      notes: [],
      role: "steward",
    });
    expect(text).toContain(
      "You MAY use `glab` for reads and to reply on MRs (`glab mr note`)",
    );
    expect(text).not.toContain("Do not run unrestricted");
  });

  it("keeps the mounted-tools-only rule for the MR roles", () => {
    const text = agentInstructions("blurb", {
      round: 1,
      notes: [],
      role: "developer",
    });
    expect(text).toContain("Do not run unrestricted");
    expect(text).not.toContain("You MAY use `glab` for reads");
  });

  it("gives the janitor its own refactor merge lane", () => {
    const text = agentInstructions("blurb", {
      round: 1,
      notes: [],
      role: "janitor",
    });
    expect(text).toContain("You merge only `kit::refactor` MRs");
    expect(text).not.toContain("No human approval is involved");
  });

  it("tells the MR roles human input is only for questions", () => {
    const text = agentInstructions("blurb", {
      round: 1,
      notes: [],
      role: "developer",
    });
    expect(text).toContain("call `mr_ask_human`");
    expect(text).toContain("human::question");
    expect(text).not.toContain("human::approved");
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
      const text = agentInstructions("blurb", { round: 1, notes: [], role });
      expect(occurrences(text, ANCHOR), role).toBe(1);
      expect(text).toContain("When the wake asks nothing of this role");
      expect(text).toMatch(/One per wake[.:]/);
    }
  });

  it("names the mounted tool for the MR roles and glab for the steward", () => {
    const developer = agentInstructions("blurb", {
      round: 1,
      notes: [],
      role: "developer",
    });
    expect(developer).toContain("call `mr_announce`");
    expect(developer).toContain("when this wake will change something");
    const steward = agentInstructions("blurb", {
      round: 1,
      notes: [],
      role: "steward",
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
