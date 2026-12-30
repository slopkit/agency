import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createGitLabClient, undraftTitle, webhookBody } from "./client.ts";
import { readMrContext } from "./mr-context.ts";
import { toLabelEvent } from "./mr-context-rows.ts";
import { countReviewTestRounds } from "./mr-history.ts";

const CONFIG = {
  apiUrl: "https://gitlab.example/api/v4",
  projectId: "102",
  token: "api-token",
};

/**
 * `rows` followed by filler up to the 100-row page every listing here asks for.
 *
 * The shared walk ends a short batch, and GitLab announces a next page only on
 * a page it filled. A fixture that wants a second page therefore has to answer
 * a full first one; the second page can stay short, which is how the walk ends.
 */
function page<T>(rows: T[], filler: (i: number) => T): T[] {
  return [
    ...rows,
    ...Array.from({ length: 100 - rows.length }, (_, i) => filler(i)),
  ];
}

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

describe("compareChanges", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads both sides of every diff path", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", (url: string) => {
      urls.push(String(url));
      return Promise.resolve(new Response(JSON.stringify({
        diffs: [
          { old_path: "a.md", new_path: "a.md" },
          { old_path: "old.md", new_path: "new.md", renamed_file: true },
        ],
      }), { status: 200 }));
    });
    const result = await createGitLabClient(CONFIG).compareChanges("aaa", "bbb");
    expect(urls[0]).toContain("/repository/compare?from=aaa&to=bbb");
    expect(result).toEqual({
      paths: ["a.md", "old.md", "new.md"],
      truncated: false,
    });
  });

  it("reports a timed-out or capped comparison as truncated", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.resolve(new Response(JSON.stringify({
        compare_timeout: true,
        diffs: [{ old_path: ".slopkit/specs/demo/SPEC.md", new_path: ".slopkit/specs/demo/SPEC.md" }],
      }), { status: 200 })));
    await expect(
      createGitLabClient(CONFIG).compareChanges("aaa", "bbb"),
    ).resolves.toEqual({
      paths: [".slopkit/specs/demo/SPEC.md"],
      truncated: true,
      truncationReason: "compare_timeout",
    });
  });

  it("surfaces a failed compare read", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.resolve(new Response("Forbidden", { status: 403 })));
    await expect(
      createGitLabClient(CONFIG).compareChanges("aaa", "bbb"),
    ).rejects.toThrow(/compare aaa\.\.bbb: 403/);
  });
});

describe("uploadFile", () => {
  it("posts the file as multipart and returns GitLab's markdown", async () => {
    const dir = await mkdtemp(join(tmpdir(), "gitlab-upload-"));
    try {
      const file = join(dir, "pricing.png");
      await writeFile(file, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      const upload = {
        alt: "pricing",
        url: "/uploads/abc/pricing.png",
        full_path: "/uploads/abc/pricing.png",
        markdown: "![pricing](/uploads/abc/pricing.png)",
      };
      const fetchFn = vi.fn(async (
        _url: string | URL | Request,
        _init?: RequestInit,
      ) => new Response(JSON.stringify(upload), { status: 201 }));
      const client = createGitLabClient({
        ...CONFIG,
        fetchFn: fetchFn as unknown as typeof fetch,
      });
      await expect(client.uploadFile(file)).resolves.toEqual(upload);
      const [url, init] = fetchFn.mock.calls[0] ?? [];
      expect(String(url)).toBe(
        "https://gitlab.example/api/v4/projects/102/uploads",
      );
      expect(init?.method).toBe("POST");
      const form = init?.body as FormData;
      expect(form).toBeInstanceOf(FormData);
      const part = form.get("file") as File;
      expect(part.name).toBe("pricing.png");
      expect(part.type).toBe("image/png");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it.each([
    ["flow.mp4", "video/mp4"],
    ["flow.webm", "video/webm"],
    ["demo.cast", "application/x-asciicast"],
  ])("sends the recording %s as %s", async (name, type) => {
    const dir = await mkdtemp(join(tmpdir(), "gitlab-upload-"));
    try {
      const file = join(dir, name);
      await writeFile(file, "recording");
      const fetchFn = vi.fn(async (
        _url: string | URL | Request,
        _init?: RequestInit,
      ) => new Response("{}", { status: 201 }));
      const client = createGitLabClient({
        ...CONFIG,
        fetchFn: fetchFn as unknown as typeof fetch,
      });
      await client.uploadFile(file);
      const form = fetchFn.mock.calls[0]?.[1]?.body as FormData;
      expect((form.get("file") as File).type).toBe(type);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("fetchMrLabelEvents", () => {
  const EVENT_ROWS = [
    {
      action: "add",
      label: { name: "status::ready-for-review" },
      created_at: "2026-01-01T10:00:00Z",
      user: { username: "bot-developer" },
    },
    {
      action: "add",
      label: { name: "status::changes-requested" },
      created_at: "2026-01-02T10:00:00Z",
      user: { username: "bot-reviewer" },
    },
    // Not a label change: no name, and no add/remove.
    { action: "approved", label: null, created_at: "2026-01-03T10:00:00Z" },
  ];

  function clientAnswering(
    answer: (url: string, headers: Record<string, string>) => Response,
    authScheme?: "private-token" | "bearer",
  ) {
    const calls: Array<{ url: string; headers: Record<string, string> }> = [];
    const fetchFn = (async (
      input: string | URL | Request,
      init: RequestInit = {},
    ) => {
      const url = String(input);
      const headers = (init.headers ?? {}) as Record<string, string>;
      calls.push({ url, headers });
      return answer(url, headers);
    }) as typeof fetch;
    return {
      calls,
      client: createGitLabClient({ ...CONFIG, fetchFn, ...(authScheme ? { authScheme } : {}) }),
    };
  }

  it("answers the tool-facing rows without the actor", async () => {
    const { client } = clientAnswering(() =>
      new Response(JSON.stringify(EVENT_ROWS), { status: 200 })
    );
    await expect(client.fetchMrLabelEvents(3)).resolves.toEqual([
      {
        action: "add",
        label: "status::ready-for-review",
        createdAt: "2026-01-01T10:00:00Z",
      },
      {
        action: "add",
        label: "status::changes-requested",
        createdAt: "2026-01-02T10:00:00Z",
      },
    ]);
  });

  it("makes one request when the page announces a cursor", async () => {
    const { client, calls } = clientAnswering((url) =>
      new Response(
        JSON.stringify(
          url.includes("resource_label_events")
            ? page([EVENT_ROWS[0]], (i) => ({
              action: "add",
              label: { name: "status::ready" },
              created_at: `2026-01-01T10:00:${String(i).padStart(2, "0")}Z`,
              user: { username: "bot-planner" },
            }))
            : [],
        ),
        { status: 200, headers: { "x-next-page": "2" } },
      )
    );
    await client.fetchMrLabelEvents(3);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toContain("resource_label_events?per_page=100&page=1");
  });

  it("answers the console's bearer client the same rows", async () => {
    // The console holds the signed-in person's OAuth token, which GitLab only
    // accepts as a bearer; a PRIVATE-TOKEN request is a 401 there.
    const strict = (url: string, headers: Record<string, string>) =>
      headers["Authorization"] === "Bearer api-token"
        ? new Response(JSON.stringify(EVENT_ROWS), { status: 200 })
        : new Response("unauthorized", { status: 401 });

    const bearer = clientAnswering(strict, "bearer");
    const pat = clientAnswering(strict);
    const expected = await bearer.client.fetchMrLabelEvents(3);

    expect(bearer.calls[0]?.headers["Authorization"]).toBe(
      "Bearer api-token",
    );
    expect(bearer.calls[0]?.headers["PRIVATE-TOKEN"]).toBeUndefined();
    // Without the scheme the same stub answers 401, so the rows above are the
    // bearer path's answer rather than an accidental one.
    await expect(pat.client.fetchMrLabelEvents(3)).rejects.toThrow(
      "list label events on !3: 401",
    );
    expect(expected).toHaveLength(2);
  });

  it("names the read and carries the status when it fails", async () => {
    const { client } = clientAnswering(() =>
      new Response("upstream down", { status: 503 })
    );
    await expect(client.fetchMrLabelEvents(3)).rejects.toThrow(
      "list label events on !3: 503 upstream down",
    );
  });

  it("counts the same rounds from the tool path and the wake's reader", async () => {
    const answer = () =>
      new Response(JSON.stringify(EVENT_ROWS), { status: 200 });
    const { client } = clientAnswering(answer);
    const fetchFn = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/resource_label_events")) return answer();
      return new Response(JSON.stringify([]), { status: 200 });
    }) as typeof fetch;

    const toolRounds = countReviewTestRounds(
      await client.fetchMrLabelEvents(3),
    ).rounds;
    const wake = await readMrContext({
      apiUrl: CONFIG.apiUrl,
      token: CONFIG.token,
      projectId: CONFIG.projectId,
      mrIid: 3,
      fetchFn,
    });
    const wakeRounds = countReviewTestRounds(
      wake.labelEvents.map(toLabelEvent),
    ).rounds;

    expect(wakeRounds).toBe(toolRounds);
    expect(toolRounds).toBe(1);
  });
});

describe("listOpenMergeRequests", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("follows x-next-page and defaults labels to an empty list", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", (url: string) => {
      urls.push(String(url));
      const body = urls.length === 1
        ? page(
          [{ iid: 53, title: "a", labels: ["kit::docs"] }],
          (i) => ({ iid: 53, title: `filler ${i}`, labels: [] }),
        )
        : [{ iid: 59, title: "b" }];
      return Promise.resolve(
        new Response(JSON.stringify(body), {
          status: 200,
          headers: urls.length === 1 ? { "x-next-page": "2" } : {},
        }),
      );
    });
    const mrs = await createGitLabClient(CONFIG).listOpenMergeRequests();
    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain("state=opened");
    expect(urls[1]).toContain("page=2");
    expect(mrs[0]?.iid).toBe(53);
    expect(mrs.at(-1)?.iid).toBe(59);
    expect(mrs).toHaveLength(101);
    expect(mrs[0]?.labels).toEqual(["kit::docs"]);
    // A host that omits labels must not make the caller's filter throw.
    expect(mrs.at(-1)?.labels).toEqual([]);
  });

  it("surfaces a non-OK response instead of an empty list", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.resolve(new Response("nope", { status: 403 })));
    await expect(
      createGitLabClient(CONFIG).listOpenMergeRequests(),
    ).rejects.toThrow(/list open MRs: 403/);
  });
});

describe("listMrNotesSince", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** One page per entry, each answered with the given notes and next page. */
  function paged(pages: unknown[][]) {
    const urls: string[] = [];
    vi.stubGlobal("fetch", (url: string) => {
      urls.push(String(url));
      const page = Number(/[?&]page=(\d+)/.exec(String(url))?.[1] ?? "1");
      return Promise.resolve(
        new Response(JSON.stringify(pages[page - 1] ?? []), {
          status: 200,
          headers: page < pages.length ? { "x-next-page": String(page + 1) } : {},
        }),
      );
    });
    return urls;
  }

  const at = (iso: string, id = 1) => ({
    id,
    body: "note",
    system: false,
    created_at: iso,
    author: { username: "bot-developer" },
  });

  it("asks newest first and stops at the first note older than the clock", async () => {
    const urls = paged([
      [at("2026-11-15T09:00:00.000Z", 3), at("2026-11-15T08:00:00.000Z", 2)],
      // Older than the clock: everything after it is older still, so the walk
      // ends here rather than reading the third page.
      [at("2026-11-15T07:00:00.000Z", 1)],
      [at("2026-11-14T00:00:00.000Z", 0)],
    ]);
    const notes = await createGitLabClient(CONFIG).listMrNotesSince(
      229,
      "2026-11-15T07:21:12.000Z",
    );
    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain("sort=desc&order_by=created_at");
    expect(urls[1]).toContain("page=2");
    expect(notes.map((n) => n.id)).toEqual([3, 2]);
  });

  it("walks every page when the whole thread is newer than the clock", async () => {
    const urls = paged([
      [at("2026-11-15T09:00:00.000Z", 3)],
      [at("2026-11-15T08:00:00.000Z", 2)],
      [at("2026-11-15T07:30:00.000Z", 1)],
    ]);
    const notes = await createGitLabClient(CONFIG).listMrNotesSince(
      229,
      "2026-11-15T07:21:12.000Z",
    );
    expect(urls).toHaveLength(3);
    expect(notes.map((n) => n.id)).toEqual([3, 2, 1]);
  });

  it("keeps a note written in the same second as the clock", async () => {
    paged([[at("2026-11-15T07:21:12.000Z", 1)]]);
    const notes = await createGitLabClient(CONFIG).listMrNotesSince(
      229,
      "2026-11-15T07:21:12.000Z",
    );
    expect(notes).toHaveLength(1);
  });

  it("surfaces a refused read instead of reporting an empty thread", async () => {
    // An empty answer means "no such note", so a failed read must not look
    // like one: the caller counts it as unjudged.
    vi.stubGlobal("fetch", () =>
      Promise.resolve(new Response("nope", { status: 403 })));
    await expect(
      createGitLabClient(CONFIG).listMrNotesSince(229, "2026-11-15T07:21:12.000Z"),
    ).rejects.toThrow(/list notes on !229: 403/);
  });
});

describe("listMergeRequestsByLabels", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("asks for each label on its own and unions the pages", async () => {
    // One request per label: that host reads two names from the same scope as
    // a conjunction that matches nothing, so asking for both approval labels
    // in one `labels=` would report zero approved MRs while one was open.
    const urls: string[] = [];
    vi.stubGlobal("fetch", (url: string) => {
      urls.push(String(url));
      const page2 = urls.length % 2 === 0;
      const approved = urls.length <= 2;
      // Page one repeats its own row to fill the page: the shared walk ends a
      // short batch, and what this case is about is the union across two labels
      // and two pages, so a repeated row must still be counted once.
      const body = approved
        ? (page2
          ? [{ iid: 59, labels: ["status::approved"] }]
          : page(
            [{ iid: 57, labels: ["status::approved"] }],
            () => ({ iid: 57, labels: ["status::approved"] }),
          ))
        : (page2
          ? [{ iid: 65, labels: ["status::deploy-approved"] }, { iid: 59 }]
          : page(
            [{ iid: 65, labels: ["status::deploy-approved"] }],
            () => ({ iid: 65, labels: ["status::deploy-approved"] }),
          ));
      return Promise.resolve(
        new Response(JSON.stringify(body), {
          status: 200,
          // Only a first page points at a second one; page 2 is the last.
          headers: page2 ? { "x-next-page": "" } : { "x-next-page": "2" },
        }),
      );
    });
    const { mrs, pages } = await createGitLabClient(CONFIG)
      .listMergeRequestsByLabels(["status::approved", "status::deploy-approved"]);
    // Each label read two pages: four requests, and that is what `pages` says.
    expect(urls).toHaveLength(4);
    for (const url of urls) {
      expect(url).toContain("with_merge_status_recheck=true");
    }
    // The query carries exactly one label name, encoded on its own.
    expect(urls[0]).toContain("labels=status%3A%3Aapproved&");
    expect(urls[2]).toContain("labels=status%3A%3Adeploy-approved&");
    expect(urls[0]).not.toContain("%2C");
    expect(urls[2]).not.toContain("%2C");
    expect(urls[1]).toContain("page=2");
    expect(pages).toBe(4);
    // Both labels contribute, and MR 59 — returned by both reads — appears once.
    expect(mrs.map((m) => m.iid).sort((a, b) => a - b)).toEqual([57, 59, 65]);
    expect(mrs.filter((m) => m.iid === 59)).toHaveLength(1);
    expect(mrs.find((m) => m.iid === 59)?.labels).toEqual([]);
  });

  it("rejects on a refused read instead of returning an empty list", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.resolve(new Response("nope", { status: 403 })));
    await expect(
      createGitLabClient(CONFIG).listMergeRequestsByLabels(["status::approved"]),
    ).rejects.toThrow(/list MRs by labels: 403/);
  });

  it("sends no request when there are no labels to filter by", async () => {
    const fetchFn = vi.fn();
    vi.stubGlobal("fetch", fetchFn);
    const result = await createGitLabClient(CONFIG).listMergeRequestsByLabels([]);
    expect(result).toEqual({ mrs: [], pages: 0 });
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe("listTree", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("follows x-next-page and joins the pages", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", (url: string) => {
      urls.push(String(url));
      const body = urls.length === 1
        ? page(
          [{ path: ".slopkit", type: "tree" }],
          (i) => ({ path: `.slopkit/dir${i}`, type: "tree" }),
        )
        : [{ path: ".slopkit/config.ts", type: "blob", name: "config.ts" }];
      return Promise.resolve(
        new Response(JSON.stringify(body), {
          status: 200,
          headers: urls.length === 1 ? { "x-next-page": "2" } : {},
        }),
      );
    });
    const entries = await createGitLabClient(CONFIG).listTree(".slopkit", "main");
    expect(urls[0]).toContain("recursive=true");
    expect(urls[1]).toContain("page=2");
    expect(entries[0]?.path).toBe(".slopkit");
    expect(entries.at(-1)?.path).toBe(".slopkit/config.ts");
    expect(entries).toHaveLength(101);
  });

  it("returns an empty list for a path that does not exist yet", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.resolve(new Response("not found", { status: 404 })));
    await expect(
      createGitLabClient(CONFIG).listTree(".slopkit", "main"),
    ).resolves.toEqual([]);
  });

  it("surfaces any other failure instead of an empty list", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.resolve(new Response("nope", { status: 500 })));
    await expect(
      createGitLabClient(CONFIG).listTree(".slopkit", "main"),
    ).rejects.toThrow(/list tree \.slopkit: 500/);
  });
});

/**
 * A host that answers one listing page per request.
 *
 * `x-next-page` is announced only while another page waits, which is the rule
 * the shared walk reads: a fixture that always announced one would never end.
 */
function stubPaged(pages: unknown[][]): string[] {
  const urls: string[] = [];
  vi.stubGlobal("fetch", (url: string) => {
    urls.push(String(url));
    const index = Number(/[?&]page=(\d+)/.exec(String(url))?.[1] ?? "1");
    return Promise.resolve(
      new Response(JSON.stringify(pages[index - 1] ?? []), {
        status: 200,
        ...(index < pages.length
          ? { headers: { "x-next-page": String(index + 1) } }
          : {}),
      }),
    );
  });
  return urls;
}

/** A row the event walks can count, with the time the count is keyed on. */
function mergedRow(iid: number, mergedAt: string) {
  return { iid, state: "merged", labels: [], merged_at: mergedAt };
}

describe("listMergeRequestsMergedSince", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("asks the documented merge filter, newest merge first", async () => {
    const urls = stubPaged([[]]);
    await createGitLabClient(CONFIG).listMergeRequestsMergedSince({
      since: "2026-12-08T02:04:08.246Z",
      maxPages: 5,
    });
    // `merged_after` is the host's merge-date filter; `updated_after` answered
    // description rewrites, which is the defect this read replaced.
    expect(urls[0]).toContain("state=merged&merged_after=2026-12-08T02%3A04%3A08.246Z");
    expect(urls[0]).toContain("order_by=merged_at&sort=desc");
    expect(urls[0]).toContain("per_page=100");
    expect(urls[0]).not.toContain("updated_after");
  });

  it("walks every page the listing has inside the bound", async () => {
    stubPaged([
      page([mergedRow(265, "2026-11-28T13:50:18Z")], (i) =>
        mergedRow(300 + i, "2026-11-01T00:00:00Z")),
      [mergedRow(268, "2026-12-01T09:12:03Z")],
    ]);
    const window = await createGitLabClient(CONFIG).listMergeRequestsMergedSince({
      since: "2026-11-01T00:00:00Z",
      maxPages: 5,
    });
    expect(window.pages).toBe(2);
    expect(window.items).toHaveLength(101);
    expect(window.truncated).toBe(false);
  });

  it("says a walk ended at its page budget with rows behind it", async () => {
    // The count these reads feed decides whether a tracker may close, so a
    // walk that stopped early has to say so rather than look complete.
    stubPaged([
      page([], (i) => mergedRow(400 + i, "2026-11-01T00:00:00Z")),
      [mergedRow(268, "2026-12-01T09:12:03Z")],
    ]);
    const window = await createGitLabClient(CONFIG).listMergeRequestsMergedSince({
      since: "2026-11-01T00:00:00Z",
      maxPages: 1,
    });
    expect(window.items).toHaveLength(100);
    expect(window.pages).toBe(1);
    expect(window.truncated).toBe(true);
  });

  it("is not a bound when the listing ended at the budget on its own", async () => {
    stubPaged([[mergedRow(265, "2026-11-28T13:50:18Z")]]);
    const window = await createGitLabClient(CONFIG).listMergeRequestsMergedSince({
      since: "2026-11-01T00:00:00Z",
      maxPages: 1,
    });
    expect(window.truncated).toBe(false);
  });

  it("surfaces a failed read instead of an empty listing", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.resolve(new Response("Forbidden", { status: 403 })));
    await expect(
      createGitLabClient(CONFIG).listMergeRequestsMergedSince({
        since: "2026-11-01",
        maxPages: 5,
      }),
    ).rejects.toThrow(/list merged MRs: 403/);
  });
});

describe("listClosedMergeRequestCandidates", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("reads the closed candidates a host can offer, newest change first", async () => {
    const urls = stubPaged([[]]);
    await createGitLabClient(CONFIG).listClosedMergeRequestCandidates({
      changedSince: "2026-11-10T02:03:39Z",
      maxPages: 5,
    });
    // No close-date filter exists on this endpoint, so these are candidates:
    // the caller keeps only the rows whose `closed_at` is inside its window.
    expect(urls[0]).toContain("state=closed&updated_after=2026-11-10T02%3A03%3A39Z");
    expect(urls[0]).toContain("order_by=updated_at&sort=desc");
    expect(urls[0]).toContain("per_page=100");
  });

  it("returns the rows with their labels defaulted", async () => {
    stubPaged([[{ iid: 410, state: "closed", closed_at: "2026-12-08T09:00:00Z" }]]);
    const window = await createGitLabClient(CONFIG)
      .listClosedMergeRequestCandidates({
        changedSince: "2026-12-08T02:04:08Z",
        maxPages: 5,
      });
    expect(window.items).toEqual([
      { iid: 410, state: "closed", closed_at: "2026-12-08T09:00:00Z", labels: [] },
    ]);
    expect(window.truncated).toBe(false);
  });
});

describe("listMergedMergeRequests", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("asks for merged MRs updated since the timestamp, one page of 100", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", (url: string) => {
      urls.push(String(url));
      return Promise.resolve(
        new Response(
          JSON.stringify([{ iid: 133, labels: ["kit::task", "status::blocked"] }]),
          { status: 200 },
        ),
      );
    });
    const mrs = await createGitLabClient(CONFIG)
      .listMergedMergeRequests({ updatedAfter: "2026-10-29T02:03:39Z" });
    expect(mrs.map((mr) => mr.iid)).toEqual([133]);
    expect(mrs[0]?.labels).toContain("status::blocked");
    expect(urls[0]).toContain("state=merged");
    expect(urls[0]).toContain("updated_after=2026-10-29T02%3A03%3A39Z");
    expect(urls[0]).toContain("per_page=100&page=1");
  });

  it("maps a missing label list to empty rather than undefined", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.resolve(new Response(JSON.stringify([{ iid: 137 }]), { status: 200 })));
    const mrs = await createGitLabClient(CONFIG)
      .listMergedMergeRequests({ updatedAfter: "2026-10-29" });
    expect(mrs[0]?.labels).toEqual([]);
  });

  it("throws with the status on a refused read", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.resolve(new Response("Forbidden", { status: 403 })));
    await expect(
      createGitLabClient(CONFIG).listMergedMergeRequests({ updatedAfter: "x" }),
    ).rejects.toThrow(/403/);
  });
});

describe("listMergeRequestsCreatedSince", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("asks for MRs in any state created since the timestamp", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", (url: string) => {
      urls.push(String(url));
      return Promise.resolve(
        new Response(JSON.stringify([{ iid: 465, state: "merged" }]), { status: 200 }),
      );
    });
    const mrs = await createGitLabClient(CONFIG)
      .listMergeRequestsCreatedSince("2026-12-30T00:00:00Z");
    expect(mrs).toEqual([{ iid: 465, state: "merged", labels: [] }]);
    expect(urls[0]).toContain("state=all");
    expect(urls[0]).toContain("created_after=2026-12-30T00%3A00%3A00Z");
  });
});

describe("stall-issue surface", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("lists open issues by label, URL-encoded, following pages", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", (url: string) => {
      urls.push(String(url));
      const body = urls.length === 1
        ? page(
          [{ iid: 42, description: "a" }],
          (i) => ({ iid: 1000 + i, description: "filler" }),
        )
        : [{ iid: 43, description: null }];
      return Promise.resolve(
        new Response(JSON.stringify(body), {
          status: 200,
          headers: urls.length === 1 ? { "x-next-page": "2" } : {},
        }),
      );
    });
    const issues = await createGitLabClient(CONFIG)
      .listOpenIssuesByLabels(["kit::stalled-merges"]);
    expect(issues[0]).toEqual({ iid: 42, description: "a" });
    // A missing description must not become `undefined` and crash a compare.
    expect(issues.at(-1)).toEqual({ iid: 43, description: null });
    expect(urls[0]).toContain("state=opened");
    expect(urls[0]).toContain("kit%3A%3Astalled-merges");
    expect(urls[1]).toContain("page=2");
  });

  it("sends no request when there are no labels to filter by", async () => {
    vi.stubGlobal("fetch", () => {
      throw new Error("should not fetch");
    });
    expect(
      await createGitLabClient(CONFIG).listOpenIssuesByLabels([]),
    ).toEqual([]);
  });

  it("creates the label only when it is missing", async () => {
    const methods: string[] = [];
    vi.stubGlobal("fetch", (_url: string, init: RequestInit = {}) => {
      const method = (init.method || "GET").toUpperCase();
      methods.push(method);
      if (method === "GET") {
        return Promise.resolve(new Response("{}", { status: 200 }));
      }
      throw new Error("should not create an existing label");
    });
    await createGitLabClient(CONFIG).ensureLabel("kit::stalled-merges", "#B60205");
    expect(methods).toEqual(["GET"]);
  });

  it("creates a missing label and tolerates a concurrent create", async () => {
    vi.stubGlobal("fetch", (_url: string, init: RequestInit = {}) => {
      const method = (init.method || "GET").toUpperCase();
      if (method === "GET") {
        return Promise.resolve(new Response("not found", { status: 404 }));
      }
      return Promise.resolve(new Response("exists", { status: 409 }));
    });
    await expect(
      createGitLabClient(CONFIG).ensureLabel("kit::stalled-merges", "#B60205"),
    ).resolves.toBeUndefined();
  });

  it("posts an issue with its labels as a comma-joined list", async () => {
    let body: Record<string, unknown> = {};
    vi.stubGlobal("fetch", (_url: string, init: RequestInit = {}) => {
      body = JSON.parse(String(init.body)) as Record<string, unknown>;
      return Promise.resolve(
        new Response(JSON.stringify({ iid: 7, web_url: "u" }), { status: 201 }),
      );
    });
    const issue = await createGitLabClient(CONFIG).createIssue({
      title: "t",
      description: "d",
      labels: ["kit::stalled-merges"],
    });
    expect(issue.iid).toBe(7);
    expect(body).toMatchObject({ title: "t", labels: "kit::stalled-merges" });
  });

  it("lists active project members as usernames", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.resolve(
        new Response(
          JSON.stringify([
            { username: "wsosnowski", state: "active" },
            { username: "bot-developer", state: "active" },
            { username: "gone", state: "blocked" },
          ]),
          { status: 200 },
        ),
      ));
    expect(
      await createGitLabClient(CONFIG).listProjectMemberUsernames(),
    ).toEqual(["wsosnowski", "bot-developer"]);
  });
});

describe("award emoji", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("lists and writes awards on the comment's own path", async () => {
    const calls: Array<{ method: string; url: string; body?: unknown }> = [];
    vi.stubGlobal("fetch", (url: string, init: RequestInit = {}) => {
      const method = (init.method || "GET").toUpperCase();
      calls.push({
        method,
        url: String(url),
        body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
      });
      return Promise.resolve(
        method === "GET"
          ? new Response(JSON.stringify([{ name: "eyes" }]), { status: 200 })
          : new Response(JSON.stringify({ id: 7, name: "eyes" }), {
            status: 201,
          }),
      );
    });
    const gitlab = createGitLabClient(CONFIG);
    const awards = await gitlab.listAwardEmoji({ mrIid: 3, noteId: 9001 });
    expect(awards).toEqual([{ name: "eyes" }]);
    expect(await gitlab.awardEmoji({
      mrIid: 3,
      noteId: 9001,
      name: "eyes",
    })).toEqual({ duplicate: false });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "GET https://gitlab.example/api/v4/projects/102/merge_requests/3/notes/9001/award_emoji?per_page=100&page=1",
      "POST https://gitlab.example/api/v4/projects/102/merge_requests/3/notes/9001/award_emoji",
    ]);
    expect(calls[1]?.body).toEqual({ name: "eyes" });
  });

  it("writes awards on the MR's own path when there is no comment", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", (url: string, init: RequestInit = {}) => {
      urls.push(`${(init.method || "GET").toUpperCase()} ${String(url)}`);
      return Promise.resolve(
        (init.method || "GET").toUpperCase() === "GET"
          ? new Response("[]", { status: 200 })
          : new Response("{}", { status: 201 }),
      );
    });
    const gitlab = createGitLabClient(CONFIG);
    await gitlab.listAwardEmoji({ mrIid: 3 });
    await gitlab.awardEmoji({ mrIid: 3, name: "x" });
    expect(urls).toEqual([
      "GET https://gitlab.example/api/v4/projects/102/merge_requests/3/award_emoji?per_page=100&page=1",
      "POST https://gitlab.example/api/v4/projects/102/merge_requests/3/award_emoji",
    ]);
  });

  it("maps the duplicate answer to success", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.resolve(
        new Response(
          JSON.stringify({ message: { name: ["has already been taken"] } }),
          { status: 400 },
        ),
      ));
    expect(
      await createGitLabClient(CONFIG).awardEmoji({ mrIid: 3, name: "eyes" }),
    ).toEqual({ duplicate: true });
  });

  it("throws a status and body that carry no credential", async () => {
    vi.stubGlobal("fetch", () =>
      Promise.resolve(new Response("server exploded", { status: 500 })));
    await expect(
      createGitLabClient(CONFIG).awardEmoji({
        mrIid: 3,
        noteId: 9001,
        name: "eyes",
      }),
    ).rejects.toThrow(
      "award eyes on !3 note 9001: 500 server exploded",
    );
    await expect(
      createGitLabClient(CONFIG).awardEmoji({
        mrIid: 3,
        noteId: 9001,
        name: "eyes",
      }),
    ).rejects.not.toThrow(CONFIG.token);
  });
});

describe("one request shape", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** Answers every call, recording the request each method actually built. */
  function recordingFetch(
    answer: (call: { method: string; url: string }) => Response,
  ): Array<{ method: string; url: string; signal?: AbortSignal | null }> {
    const calls: Array<{
      method: string;
      url: string;
      signal?: AbortSignal | null;
    }> = [];
    vi.stubGlobal("fetch", (url: string, init: RequestInit = {}) => {
      const method = (init.method || "GET").toUpperCase();
      calls.push({ method, url: String(url), signal: init.signal });
      return Promise.resolve(answer({ method, url: String(url) }));
    });
    return calls;
  }

  it("gives every call the named timeout, including the ones that read a raw response", async () => {
    // Five calls, three of which build their own request to read the raw
    // response (an award's 400 body, a note page's cursor, a commit's merge
    // requests) and two that only want a parsed body.
    const calls = recordingFetch(({ method, url }) => {
      if (url.includes("/award_emoji")) return new Response("{}", { status: 201 });
      if (method === "POST") {
        return new Response(JSON.stringify({ iid: 4 }), { status: 201 });
      }
      return new Response("[]", { status: 200 });
    });
    const client = createGitLabClient(CONFIG);
    await client.awardEmoji({ mrIid: 3, name: "eyes" });
    await client.createIssue({ title: "t", description: "d" });
    await client.listCommitsSince({ ref: "main", since: "2026-10-29" });
    await client.listMrNotesSince(3, "2026-10-29T00:00:00Z");
    await client.mergeRequestsForCommit("abc123");

    expect(calls.length).toBeGreaterThanOrEqual(5);
    for (const call of calls) {
      expect(call.signal, `${call.method} ${call.url} carries no signal`)
        .toBeInstanceOf(AbortSignal);
    }
  });

  it("reads a missing label as the ordinary answer and creates it", async () => {
    const calls = recordingFetch(({ method }) =>
      method === "GET"
        ? new Response("404 Not Found", { status: 404 })
        : new Response("{}", { status: 201 })
    );
    await expect(
      createGitLabClient(CONFIG).ensureLabel("kit::task", "#428BCA"),
    ).resolves.toBeUndefined();
    expect(calls.map((c) => c.method)).toEqual(["GET", "POST"]);
  });

  it("reads a concurrent label create as done, not as a failure", async () => {
    recordingFetch(({ method }) =>
      method === "GET"
        ? new Response("404 Not Found", { status: 404 })
        : new Response("{}", { status: 409 })
    );
    await expect(
      createGitLabClient(CONFIG).ensureLabel("kit::task", "#428BCA"),
    ).resolves.toBeUndefined();
  });
});

describe("listProjectPipelines", () => {
  it("asks for the ref's newest pipeline, newest first", async () => {
    const fetchFn = vi.fn(async () =>
      new Response(JSON.stringify([{ id: 5, status: "failed" }]), {
        status: 200,
      })
    );
    const client = createGitLabClient({ ...CONFIG, fetchFn });
    expect(
      await client.listProjectPipelines({ ref: "main", perPage: 1 }),
    ).toEqual([{ id: 5, status: "failed" }]);
    const url = String((fetchFn.mock.calls[0] as unknown[])[0]);
    expect(url).toContain("/projects/102/pipelines?");
    expect(url).toContain("ref=main");
    expect(url).toContain("per_page=1");
    expect(url).toContain("order_by=id");
    expect(url).toContain("sort=desc");
  });
});

describe("undraftTitle", () => {
  it.each([
    ["Draft: Plan", "Plan"],
    ["draft: Plan", "Plan"],
    ["DRAFT:Plan", "Plan"],
    ["WIP: Plan", "Plan"],
    ["wip:Plan", "Plan"],
    ["[Draft] Plan", "Plan"],
    ["[DRAFT]Plan", "Plan"],
    ["(Draft) Plan", "Plan"],
    ["(draft)  Plan", "Plan"],
    ["Draft:  Plan", "Plan"],
  ])("strips %j to %j", (title, expected) => {
    expect(undraftTitle(title)).toBe(expected);
  });

  it("leaves a title without a leading draft marker alone", () => {
    expect(undraftTitle("Plan")).toBe("Plan");
    expect(undraftTitle("Drafted plan")).toBe("Drafted plan");
    expect(undraftTitle("Notes: Draft: Plan")).toBe("Notes: Draft: Plan");
  });
});
