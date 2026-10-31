import { describe, expect, it, vi } from "vitest";
import { gitlabHeaders, gitlabRequest } from "./http.ts";
import { createGitLabClient } from "./client.ts";

describe("gitlabHeaders", () => {
  it("sends a PAT as PRIVATE-TOKEN", () => {
    expect(gitlabHeaders("glpat-x")).toEqual({
      Accept: "application/json",
      "PRIVATE-TOKEN": "glpat-x",
    });
  });

  it("sends an OAuth token as a bearer token, never as PRIVATE-TOKEN", () => {
    const headers = gitlabHeaders("oauth-x", false, "bearer");
    expect(headers.Authorization).toBe("Bearer oauth-x");
    expect(headers["PRIVATE-TOKEN"]).toBeUndefined();
  });

  it("keeps both headers apart when JSON is requested", () => {
    const headers = gitlabHeaders("oauth-x", true, "bearer");
    expect(headers["Content-Type"]).toBe("application/json");
    expect(headers.Authorization).toBe("Bearer oauth-x");
  });
});

describe("gitlabRequest", () => {
  it("presents the token in the scheme it was given", async () => {
    const fetchFn = vi.fn(async () =>
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    ) as unknown as typeof fetch;
    await gitlabRequest({
      apiUrl: "https://gitlab.example/api/v4",
      token: "oauth-x",
      authScheme: "bearer",
      path: "/projects/1",
      error: "get project",
      fetchFn,
    });
    const init = vi.mocked(fetchFn).mock.calls[0][1] as RequestInit;
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer oauth-x");
    expect(headers["PRIVATE-TOKEN"]).toBeUndefined();
  });

  it("defaults to PRIVATE-TOKEN for a client that does not ask for bearer", async () => {
    const fetchFn = vi.fn(async () =>
      new Response(JSON.stringify({ id: 1 }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    ) as unknown as typeof fetch;
    const client = createGitLabClient({
      apiUrl: "https://gitlab.example/api/v4",
      projectId: "1",
      token: "glpat-x",
      fetchFn,
    });
    await client.getProject();
    const init = vi.mocked(fetchFn).mock.calls[0][1] as RequestInit;
    const headers = init.headers as Record<string, string>;
    expect(headers["PRIVATE-TOKEN"]).toBe("glpat-x");
    expect(headers.Authorization).toBeUndefined();
  });

  it("uses bearer for every call when the console asks for it", async () => {
    const fetchFn = vi.fn(async () =>
      new Response(JSON.stringify({ id: 1, description: "", title: "t" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    ) as unknown as typeof fetch;
    const client = createGitLabClient({
      apiUrl: "https://gitlab.example/api/v4",
      projectId: "1",
      token: "oauth-x",
      authScheme: "bearer",
      fetchFn,
    });
    // One request() path and one fetch-path call, so both are covered.
    await client.getProject();
    await client.getMergeRequest(3);
    for (const call of vi.mocked(fetchFn).mock.calls) {
      const headers = (call[1] as RequestInit).headers as Record<string, string>;
      expect(headers.Authorization).toBe("Bearer oauth-x");
      expect(headers["PRIVATE-TOKEN"]).toBeUndefined();
    }
  });
});
