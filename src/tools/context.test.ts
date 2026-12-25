import { afterEach, describe, expect, it } from "vitest";
import { STATUS } from "../gitlab/labels.ts";
import { toolContextFromEnv } from "./context.ts";

const KEYS = ["KIT_FORGE", "GITHUB_REPOSITORY", "GITHUB_TOKEN", "GITHUB_API_URL", "CI_PROJECT_ID"];
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("toolContextFromEnv session context", () => {
  it("keeps the context project path when the process env has none", () => {
    delete process.env.CI_PROJECT_ID;
    const ctx = toolContextFromEnv("indexer", {
      projectId: "102",
      projectPath: "slopkit/agency",
    });
    expect(ctx.projectId).toBe("102");
    expect(ctx.projectPath).toBe("slopkit/agency");
  });
});

describe("toolContextFromEnv on GitHub", () => {
  it("sets the status label and publishes the reviewer's check", async () => {
    delete process.env.CI_PROJECT_ID;
    process.env.KIT_FORGE = "github";
    process.env.GITHUB_REPOSITORY = "acme/app";
    process.env.GITHUB_TOKEN = "t";
    delete process.env.GITHUB_API_URL;
    const calls: Array<{ method: string; path: string; body?: unknown }> = [];
    globalThis.fetch = ((input: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      const path = new URL(input).pathname;
      calls.push({
        method,
        path,
        ...(init.body ? { body: JSON.parse(init.body as string) } : {}),
      });
      if (method === "GET" && path === "/repos/acme/app/pulls/7") {
        return Promise.resolve(Response.json({
          number: 7,
          id: 700,
          title: "Add thing",
          state: "open",
          html_url: "https://github.com/acme/app/pull/7",
          labels: [{ name: "kit:task" }, { name: "status:ready-for-review" }],
          head: { ref: "feature", sha: "abc123" },
          base: { ref: "main" },
        }));
      }
      return Promise.resolve(Response.json({}, { status: 200 }));
    }) as unknown as typeof fetch;

    const ctx = toolContextFromEnv("reviewer", { mrIid: 7 });
    await ctx.applyStatusChange({
      from: STATUS.readyForReview,
      to: STATUS.approved,
      sideEffects: [],
    });
    const writes = calls.filter((c) => c.method !== "GET");
    expect(writes).toEqual([
      {
        method: "PUT",
        path: "/repos/acme/app/issues/7/labels",
        body: { labels: ["kit:task", "status:approved"] },
      },
      {
        method: "POST",
        path: "/repos/acme/app/statuses/abc123",
        body: {
          state: "success",
          context: "agency/review",
          description: "The reviewer approved",
          target_url: "https://github.com/acme/app/pull/7",
        },
      },
    ]);
  });
});
