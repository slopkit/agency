import { afterEach, describe, expect, it, vi } from "vitest";
import { defaultSyncPushFromRef } from "./env-deps.ts";

const PLAN = [
  "---",
  "title: New title",
  "mr_iid: 4",
  "---",
  "new body",
  "",
].join("\n");

function json(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

describe("defaultSyncPushFromRef", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("preserves target draft state through the real push-sync binding", async () => {
    const writes: Array<Record<string, unknown>> = [];
    vi.stubGlobal("fetch", (input: string | URL, init: RequestInit = {}) => {
      const url = String(input);
      const method = (init.method ?? "GET").toUpperCase();
      if (url.includes("/repository/tree")) {
        return Promise.resolve(
          json(
            url.includes(".slopkit%2Fplans")
              ? [{ path: ".slopkit/plans/tasks/t/plan.md", type: "blob" }]
              : [],
          ),
        );
      }
      if (url.includes("/repository/files/")) {
        return Promise.resolve(
          json({
            content: Buffer.from(PLAN).toString("base64"),
            encoding: "base64",
          }),
        );
      }
      if (method === "GET" && url.endsWith("/merge_requests/4")) {
        return Promise.resolve(
          json({
            iid: 4,
            title: "Draft: Old title",
            description: "old body",
            draft: true,
          }),
        );
      }
      if (method === "PUT" && url.endsWith("/merge_requests/4")) {
        writes.push(JSON.parse(String(init.body)) as Record<string, unknown>);
        return Promise.resolve(json({ iid: 4 }));
      }
      return Promise.resolve(new Response("unexpected", { status: 404 }));
    });

    await defaultSyncPushFromRef(
      {
        projectId: "102",
        sha: "abc123",
        recordEvent: (event) => ({
          ...event,
          at: event.at ?? "2026-12-17T00:00:00Z",
        }),
      },
      { GITLAB_TOKEN: "token", GITLAB_HOST: "gitlab.example" },
    );

    expect(writes).toEqual([
      { title: "Draft: New title", description: "new body" },
    ]);
  });
});
