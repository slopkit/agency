import { describe, expect, it, vi } from "vitest";
import { gitlabFetch, gitlabHeaders, gitlabPages, gitlabRequest } from "./http.ts";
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

describe("gitlabRequest behaviours the helpers rely on", () => {
  const base = { apiUrl: "https://gitlab.example/api/v4", token: "glpat-x" };

  /** A stub that answers `body` with `status` for every call. */
  function answer(body: string, status = 200) {
    return vi.fn(async () =>
      new Response(body, { status })
    ) as unknown as typeof fetch;
  }

  it("returns null for a status the caller tolerates instead of throwing", async () => {
    const fetchFn = answer(JSON.stringify({ message: "no such path" }), 404);
    await expect(
      gitlabRequest({ ...base, path: "/x", error: "get x", allowStatus: [404], fetchFn }),
    ).resolves.toBeNull();
  });

  it("parses nothing for a body-less 204", async () => {
    const fetchFn = vi.fn(async () => new Response(null, { status: 204 })) as
      unknown as typeof fetch;
    await expect(
      gitlabRequest({ ...base, path: "/x", method: "POST", body: {}, error: "post x", fetchFn }),
    ).resolves.toBeNull();
  });

  it("names the call and carries the status on a failure", async () => {
    const fetchFn = answer("no", 403);
    await expect(
      gitlabRequest({ ...base, path: "/x", error: "get x", fetchFn }),
    ).rejects.toMatchObject({ message: "get x: 403 no", status: 403 });
  });

  it("turns the named timeout on: a stub that never answers rejects", async () => {
    // The stub honours only the signal, like a socket that stopped sending.
    // Without the shape applying a budget this promise would never settle.
    const hanging = ((_url: string, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () =>
          reject(new Error("aborted")));
      })) as unknown as typeof fetch;
    await expect(
      gitlabRequest({ ...base, path: "/x", error: "get x", fetchFn: hanging, timeoutMs: 5 }),
    ).rejects.toThrow();
  });

  it("passes a binary body through untouched and claims no content type", async () => {
    const fetchFn = answer(JSON.stringify({ id: 1 }), 200);
    const bytes = new Uint8Array([137, 80, 78, 71]);
    await gitlabFetch({ ...base, path: "/u", method: "PUT", body: bytes, fetchFn });
    const init = vi.mocked(fetchFn).mock.calls[0][1] as RequestInit;
    expect(init.body).toBe(bytes);
    expect((init.headers as Record<string, string>)["Content-Type"])
      .toBeUndefined();
  });

  it("sends a FormData body without claiming a content type", async () => {
    const fetchFn = answer(JSON.stringify({ id: 1 }), 200);
    const form = new FormData();
    form.append("avatar", new Blob([new Uint8Array([137, 80])], { type: "image/png" }), "x.png");
    await gitlabFetch({ ...base, path: "/users/1", method: "PUT", body: form, fetchFn });
    const init = vi.mocked(fetchFn).mock.calls[0][1] as RequestInit;
    expect(init.headers).toEqual({
      Accept: "application/json",
      "PRIVATE-TOKEN": "glpat-x",
    });
    expect(init.body).toBe(form);
  });
});

describe("gitlabPages", () => {
  const base = {
    apiUrl: "https://gitlab.example/api/v4",
    token: "glpat-x",
    pageSize: 2,
    error: "list rows",
  };

  /** One response per page, chosen by the `page=` the request carried. */
  function stubPages(
    pages: Array<{ rows: unknown[]; next?: string }>,
  ) {
    const urls: string[] = [];
    const fetchFn = vi.fn(async (url: string) => {
      urls.push(String(url));
      const page = Number(/[?&](?:page|p)=(\d+)/.exec(String(url))?.[1] ?? "1");
      const answer = pages[page - 1] ?? { rows: [] };
      return new Response(JSON.stringify(answer.rows), {
        status: 200,
        headers: answer.next === undefined ? {} : { "x-next-page": answer.next },
      });
    }) as unknown as typeof fetch;
    return { urls, fetchFn };
  }

  it("follows the cursor while a full batch announces one", async () => {
    const { urls, fetchFn } = stubPages([
      { rows: [{ id: 1 }, { id: 2 }], next: "2" },
      { rows: [{ id: 3 }] },
    ]);
    const read = await gitlabPages({ ...base, path: "/rows?per_page=2", fetchFn });
    expect(read.items).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }]);
    expect(read.pages).toBe(2);
    expect(urls[1]).toBe("https://gitlab.example/api/v4/rows?per_page=2&page=2");
  });

  it("ends on a short batch that still announces a next page", async () => {
    // GitLab only sets `x-next-page` on a page it filled. A host that sets it on
    // a short page is announcing rows it does not have, and the walk trusts the
    // count it just read rather than the header.
    const { urls, fetchFn } = stubPages([{ rows: [{ id: 1 }], next: "2" }]);
    const read = await gitlabPages({ ...base, path: "/rows", fetchFn });
    expect(read.items).toEqual([{ id: 1 }]);
    expect(read.pages).toBe(1);
    expect(urls).toHaveLength(1);
  });

  it("ends on an empty batch", async () => {
    const { urls, fetchFn } = stubPages([{ rows: [] }]);
    const read = await gitlabPages({ ...base, path: "/rows", fetchFn });
    expect(read).toEqual({ items: [], pages: 1, truncated: false });
    expect(urls).toHaveLength(1);
  });

  it("ends when no cursor arrives", async () => {
    const { urls, fetchFn } = stubPages([
      { rows: [{ id: 1 }, { id: 2 }] },
      { rows: [{ id: 3 }, { id: 4 }] },
    ]);
    const read = await gitlabPages({ ...base, path: "/rows", fetchFn });
    expect(read.items).toHaveLength(2);
    expect(urls).toHaveLength(1);
  });

  it("throws on a cursor it cannot use instead of ending quietly", async () => {
    const { fetchFn } = stubPages([{ rows: [{ id: 1 }, { id: 2 }], next: "two" }]);
    await expect(gitlabPages({ ...base, path: "/rows", fetchFn }))
      .rejects.toMatchObject({
        message: 'list rows: x-next-page "two" is not a page',
        status: 0,
      });
  });

  it("returns what it read for a tolerated status", async () => {
    const fetchFn = vi.fn(async () =>
      new Response("not found", { status: 404 })) as unknown as typeof fetch;
    await expect(
      gitlabPages({ ...base, path: "/rows", fetchFn, allowStatus: [404] }),
    ).resolves.toEqual({ items: [], pages: 0, truncated: false });
  });

  it("trusts the page size the host served over the one it asked for", async () => {
    // A host that caps `per_page` answers a full page that looks short beside
    // the request. `x-per-page` is the size it really used, and the walk would
    // otherwise stop on page one having dropped the rest.
    const urls: string[] = [];
    const fetchFn = vi.fn(async (url: string) => {
      urls.push(String(url));
      const page = Number(/[?&]page=(\d+)/.exec(String(url))?.[1] ?? "1");
      const rows = page === 1
        ? Array.from({ length: 5 }, (_, i) => ({ id: i + 1 }))
        : [{ id: 6 }];
      return new Response(JSON.stringify(rows), {
        status: 200,
        headers: {
          "x-per-page": "5",
          ...(page === 1 ? { "x-next-page": "2" } : {}),
        },
      });
    }) as unknown as typeof fetch;

    const read = await gitlabPages({
      ...base,
      pageSize: 100,
      path: "/rows",
      fetchFn,
    });
    expect(read.items).toHaveLength(6);
    expect(read.pages).toBe(2);
    expect(urls).toHaveLength(2);
  });

  it("throws with the call's prefix when a page is not a list", async () => {
    // A 200 carrying an object (an error envelope from a proxy, say) must not
    // die inside a spread: the failure line names the listing.
    const fetchFn = vi.fn(async () =>
      new Response(JSON.stringify({ message: "nope" }), {
        status: 200,
      })) as unknown as typeof fetch;
    await expect(gitlabPages({ ...base, path: "/rows", fetchFn }))
      .rejects.toMatchObject({
        message: "list rows: expected a page of rows, got object",
        status: 200,
      });
  });

  it("stops at the caller's page cap before building the next page", async () => {
    // A full page that announces a cursor still ends the walk here: a bound is
    // this walk stopped, not a second walk, so the caller made one request and
    // `pages` says how much it looked at.
    const { urls, fetchFn } = stubPages([
      { rows: [{ id: 1 }, { id: 2 }], next: "2" },
      { rows: [{ id: 3 }] },
    ]);
    const read = await gitlabPages({
      ...base,
      path: "/rows?per_page=2",
      maxPages: 1,
      fetchFn,
    });
    // The cursor on the page the bound cut says rows are still behind it, so a
    // caller that counts these rows knows its number is a lower bound.
    expect(read).toEqual({
      items: [{ id: 1 }, { id: 2 }],
      pages: 1,
      truncated: true,
    });
    expect(urls).toHaveLength(1);
  });

  it("is not truncated when the bound landed on the last page", async () => {
    // The same walk, bounded, where the page it stopped on was short: there is
    // nothing behind it, so the count is complete rather than a lower bound.
    const { fetchFn } = stubPages([
      { rows: [{ id: 1 }, { id: 2 }], next: "2" },
      { rows: [{ id: 3 }] },
    ]);
    const read = await gitlabPages({
      ...base,
      path: "/rows?per_page=2",
      maxPages: 2,
      fetchFn,
    });
    expect(read.truncated).toBe(false);
    expect(read.items).toHaveLength(3);
  });

  it("stops after the page the caller's until accepts, keeping it", async () => {
    const { urls, fetchFn } = stubPages([
      { rows: [{ id: 1 }, { id: 2 }], next: "2" },
      { rows: [{ id: 3 }, { id: 4 }], next: "3" },
      { rows: [{ id: 5 }] },
    ]);
    const read = await gitlabPages<{ id: number }>({
      ...base,
      path: "/rows?per_page=2",
      until: (batch) => batch.some((row) => (row as { id: number }).id >= 3),
      fetchFn,
    });
    expect(read).toEqual({
      items: [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }],
      pages: 2,
      truncated: false,
    });
    expect(urls).toHaveLength(2);
  });

  it("asks the page parameter the caller names", async () => {
    const { urls, fetchFn } = stubPages([
      { rows: [{ id: 1 }, { id: 2 }], next: "2" },
      { rows: [] },
    ]);
    await gitlabPages({ ...base, path: "/rows", pageParam: "p", fetchFn });
    expect(urls[1]).toBe("https://gitlab.example/api/v4/rows?p=2");
  });
});
