import { afterEach, describe, expect, it, vi } from "vitest";
import { createGitLabClient, webhookBody } from "./client.ts";

const CONFIG = {
  apiUrl: "https://gitlab.example/api/v4",
  projectId: "102",
  token: "api-token",
};

/** Stub `fetch`, recording every request so we can read the JSON bodies. */
function stubFetch(existingHooks: Array<{ id: number; url: string }>) {
  const calls: Array<{ method: string; url: string; body?: unknown }> = [];
  vi.stubGlobal("fetch", (url: string, init: RequestInit = {}) => {
    const method = (init.method || "GET").toUpperCase();
    const body = typeof init.body === "string"
      ? JSON.parse(init.body) as unknown
      : undefined;
    calls.push({ method, url: String(url), body });
    if (method === "GET") {
      return Promise.resolve(
        new Response(JSON.stringify(existingHooks), { status: 200 }),
      );
    }
    return Promise.resolve(
      new Response(JSON.stringify({ id: 7 }), { status: 201 }),
    );
  });
  return calls;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("webhookBody", () => {
  it("enables pipeline events alongside the other relay events", () => {
    const body = webhookBody({ url: "https://relay.example/hooks/gitlab" });
    expect(body.pipeline_events).toBe(true);
    expect(body.push_events).toBe(true);
  });
});

describe("ensureProjectWebhook", () => {
  const url = "https://relay.example/hooks/gitlab";

  it("sends pipeline_events on the create POST body", async () => {
    const calls = stubFetch([]);
    const result = await createGitLabClient(CONFIG).ensureProjectWebhook({
      url,
      token: "hook-secret",
    });
    expect(result.action).toBe("created");
    const post = calls.find((c) => c.method === "POST");
    expect(post).toBeDefined();
    // Asserted twice on purpose (create and update): the two paths must carry
    // the flag, or an existing hook never learns about pipeline events.
    expect(post?.body).toMatchObject({
      url,
      pipeline_events: true,
      push_events: true,
    });
  });

  it("sends pipeline_events on the update PUT body", async () => {
    const calls = stubFetch([{ id: 42, url }]);
    const result = await createGitLabClient(CONFIG).ensureProjectWebhook({
      url,
      token: "hook-secret",
    });
    expect(result).toEqual({ id: 42, action: "updated" });
    const put = calls.find((c) => c.method === "PUT");
    expect(put).toBeDefined();
    expect(put?.url).toContain("/hooks/42");
    expect(put?.body).toMatchObject({
      url,
      pipeline_events: true,
      push_events: true,
    });
  });

  it("uses the same body for create and update", async () => {
    const createCalls = stubFetch([]);
    await createGitLabClient(CONFIG).ensureProjectWebhook({ url });
    const created = createCalls.find((c) => c.method === "POST")?.body;
    vi.unstubAllGlobals();
    const updateCalls = stubFetch([{ id: 42, url }]);
    await createGitLabClient(CONFIG).ensureProjectWebhook({ url });
    const updated = updateCalls.find((c) => c.method === "PUT")?.body;
    expect(updated).toEqual(created);
  });
});

describe("GitLabClient fetch injection", () => {
  it("uses the configured fetch for project requests", async () => {
    const fetchFn = vi.fn(async () =>
      new Response(JSON.stringify({ id: 1, iid: 2, labels: [] }), {
        status: 200,
      })
    );
    const client = createGitLabClient({ ...CONFIG, fetchFn });
    await client.getMergeRequest(2);
    expect(fetchFn).toHaveBeenCalledWith(
      "https://gitlab.example/api/v4/projects/102/merge_requests/2",
      expect.objectContaining({
        headers: expect.objectContaining({ "PRIVATE-TOKEN": "api-token" }),
      }),
    );
  });
});
