import * as v from "valibot";
import { describe, expect, it } from "vitest";
import {
  agentInstructions,
  guardianInitialDataSchema,
  kitAgentInitialDataSchema,
  stewardInitialDataSchema,
  toolContextFromEnv,
} from "./shared.ts";

describe("kitAgentInitialDataSchema", () => {
  it("keeps the project path and namespace the timeline writer reads", () => {
    // The runtime stores `v.safeParse(schema, triggerContext).output` as the
    // instance creation data, which is what `useInitialData()` returns, and
    // `v.object` drops undeclared keys — the trigger context carries both.
    const parsed = v.parse(kitAgentInitialDataSchema, {
      projectId: "102",
      mrIid: 23,
      role: "developer",
      projectPath: "slopkit/agency",
      namespace: "slopkit",
      message: "MR !23 kit/status labels updated",
    });

    expect(parsed?.projectPath).toBe("slopkit/agency");
    expect(parsed?.namespace).toBe("slopkit");
  });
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
});
