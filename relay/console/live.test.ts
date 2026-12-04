import { describe, expect, it } from "vitest";
import { createLiveDeps, createLiveTaskDeps } from "./live.ts";

type Call = {
  url: string;
  method: string;
  authorization: string | null;
  /** The shared request shape's abort signal, absent before it was adopted. */
  signal?: AbortSignal | null;
};

/** A fetch that records the call and answers the same JSON body every time. */
function stubFetch(calls: Call[], body: unknown) {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    calls.push({
      url: String(input),
      method: init?.method ?? "GET",
      authorization: new Headers(init?.headers).get("authorization"),
      signal: init?.signal,
    });
    return new Response(JSON.stringify(body), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;
}

const env = { GITLAB_HOST: "gitlab.example" };

describe("console live deps", () => {
  it("lists projects as the person's bearer token", async () => {
    const calls: Call[] = [];
    const deps = createLiveDeps({
      env,
      fetchFn: stubFetch(calls, [
        { id: 7, path_with_namespace: "group/project", name: "project" },
      ]),
      runtime: { list: async () => [] },
    });

    await deps.projects("person-token");

    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toContain(
      "https://gitlab.example/api/v4/projects?membership=true",
    );
    expect(calls[0]?.authorization).toBe("Bearer person-token");
    // The project list is the console's first paint; an unreachable
    // GitLab ends the read at the shared budget instead of hanging it.
    expect(calls[0]?.signal).toBeInstanceOf(AbortSignal);
  });

  it("posts a comment as the person's bearer token", async () => {
    const calls: Call[] = [];
    const deps = createLiveTaskDeps({
      env,
      fetchFn: stubFetch(calls, { id: 11 }),
    });

    await deps.comment({
      projectId: 7,
      iid: 3,
      token: "person-token",
      body: "hello",
    });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.url).toContain(
      "https://gitlab.example/api/v4/projects/7/merge_requests/3/notes",
    );
    expect(calls[0]?.authorization).toBe("Bearer person-token");
  });
});
