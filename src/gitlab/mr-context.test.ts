import { describe, expect, it } from "vitest";
import {
  readMrContext,
  readMrLabelEvents,
  readMrSnapshot,
  type MrContextPatience,
} from "./mr-context.ts";

const CONFIG = {
  apiUrl: "https://gitlab.example/api/v4",
  token: "tok",
  projectId: "42",
  mrIid: 3,
};

function json(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

/** A fetch that answers by path and records every request it saw. */
function stub(
  answers: (url: string) => Response,
): { fetchFn: typeof fetch; calls: string[] } {
  const calls: string[] = [];
  const fetchFn = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    return answers(url);
  }) as typeof fetch;
  return { fetchFn, calls };
}

const NEVER_SLEEP = async () => {};

/** Patience with the sleep and clock injected, so a retry costs no real time. */
function patience(
  overrides: Partial<MrContextPatience> = {},
): MrContextPatience {
  return {
    attempts: 3,
    sleep: NEVER_SLEEP,
    now: () => 0,
    ...overrides,
  };
}

const LABEL_EVENT = {
  action: "add",
  label: { name: "status::ready" },
  created_at: "2026-11-28T14:53:46.414Z",
  user: { username: "kit-planner" },
};

const DISCUSSION = {
  id: "d1",
  notes: [
    {
      id: 1128,
      type: "DiffNote",
      body: "rename this helper",
      system: false,
      created_at: "2026-03-04T09:17:22.520Z",
      author: { username: "alice" },
      position: { old_path: "src/foo.ts", new_path: "src/foo.ts", old_line: 42, new_line: 42 },
    },
  ],
};

const COMMIT = {
  short_id: "86903cab",
  title: "plan: deepen",
  authored_date: "2026-11-28T14:53:42.000+00:00",
  author_name: "Hermione",
};

const SNAPSHOT = {
  title: "One reader for a merge request's context",
  labels: ["kit::task", "status::ready"],
  description: "Split from spec !260",
  web_url: "https://gitlab.example/slopkit/agency/-/merge_requests/266",
};

/** Fill a page to `size` rows so GitLab would announce a next one. */
function page<T>(row: T, size: number): T[] {
  return Array.from({ length: size }, () => row);
}

describe("readMrContext", () => {
  it("answers the four shapes in four requests and no more", async () => {
    const { fetchFn, calls } = stub((url) => {
      if (url.includes("/resource_label_events")) return json([LABEL_EVENT]);
      if (url.includes("/discussions")) return json([DISCUSSION]);
      if (url.includes("/commits")) return json([COMMIT]);
      return json(SNAPSHOT);
    });

    const context = await readMrContext({ ...CONFIG, fetchFn });

    expect(context.labelEvents).toEqual([{
      action: "add",
      label: "status::ready",
      createdAt: "2026-11-28T14:53:46.414Z",
      user: { username: "kit-planner" },
    }]);
    expect(context.mr).toEqual({
      title: SNAPSHOT.title,
      labels: SNAPSHOT.labels,
      description: SNAPSHOT.description,
      webUrl: SNAPSHOT.web_url,
    });
    expect(context.notes).toEqual([{
      id: 1128,
      body: "rename this helper",
      createdAt: "2026-03-04T09:17:22.520Z",
      author: "alice",
      system: false,
      location: "src/foo.ts:42",
    }]);
    expect(context.commits).toEqual([{
      shortId: "86903cab",
      title: "plan: deepen",
      authoredDate: "2026-11-28T14:53:42.000+00:00",
      authorName: "Hermione",
    }]);
    expect(calls).toHaveLength(4);
  });

  it("makes one request per list read even when the page announces a cursor", async () => {
    const { fetchFn, calls } = stub((url) => {
      if (url.includes("/resource_label_events")) {
        return json(page(LABEL_EVENT, 100), 200, { "x-next-page": "2" });
      }
      if (url.includes("/discussions")) {
        return json(page(DISCUSSION, 100), 200, { "x-next-page": "2" });
      }
      if (url.includes("/commits")) {
        return json(page(COMMIT, 8), 200, { "x-next-page": "2" });
      }
      return json(SNAPSHOT);
    });

    await readMrContext({ ...CONFIG, fetchFn });

    const to = (part: string) => calls.filter((url) => url.includes(part));
    expect(to("/resource_label_events")).toHaveLength(1);
    expect(to("/discussions")).toHaveLength(1);
    expect(to("/commits")).toHaveLength(1);
    expect(calls).toHaveLength(4);
    // A page parameter is still on every list path; the bound only stops the walk.
    for (const url of calls.filter((u) => !u.endsWith("/merge_requests/3"))) {
      expect(url.endsWith("&page=1") || url.endsWith("?page=1")).toBe(true);
    }
  });

  it("answers notes newest first", async () => {
    const { fetchFn } = stub((url) => {
      if (url.includes("/resource_label_events")) return json([]);
      if (url.includes("/discussions")) {
        return json([{
          notes: [
            { id: 1, body: "older", created_at: "2026-01-01T00:00:00Z" },
            { id: 2, body: "newest", created_at: "2026-01-03T00:00:00Z" },
            { id: 3, body: "middle", created_at: "2026-01-02T00:00:00Z" },
          ],
        }]);
      }
      if (url.includes("/commits")) return json([]);
      return json(SNAPSHOT);
    });

    const context = await readMrContext({ ...CONFIG, fetchFn });
    expect(context.notes.map((n) => n.body)).toEqual(["newest", "middle", "older"]);
  });

  it("presents the credential the caller named", async () => {
    const headers: Array<Record<string, string>> = [];
    const fetchFn = (async (
      input: string | URL | Request,
      init: RequestInit = {},
    ) => {
      headers.push((init.headers ?? {}) as Record<string, string>);
      const url = String(input);
      if (url.includes("/resource_label_events")) return json([]);
      if (url.includes("/discussions")) return json([]);
      if (url.includes("/commits")) return json([]);
      return json(SNAPSHOT);
    }) as typeof fetch;

    // The console's label-event read holds an OAuth token, which GitLab only
    // accepts as a bearer. A reader that assumed PRIVATE-TOKEN would empty the
    // column with a 401.
    await readMrContext({ ...CONFIG, fetchFn, authScheme: "bearer" });

    expect(headers).toHaveLength(4);
    for (const sent of headers) {
      expect(sent["Authorization"]).toBe("Bearer tok");
      expect(sent["PRIVATE-TOKEN"]).toBeUndefined();
    }
  });
});

describe("readMrLabelEvents patience", () => {
  it("retries a transient status under the caller's policy", async () => {
    let attempts = 0;
    const { fetchFn } = stub(() => {
      attempts += 1;
      return attempts === 1
        ? json({ message: "upstream" }, 503)
        : json([LABEL_EVENT]);
    });

    const rows = await readMrLabelEvents({
      ...CONFIG,
      fetchFn,
      patience: patience(),
    });

    expect(attempts).toBe(2);
    expect(rows).toHaveLength(1);
  });

  it("makes one attempt and surfaces the failure when no policy is passed", async () => {
    let attempts = 0;
    const { fetchFn } = stub(() => {
      attempts += 1;
      return json({ message: "upstream" }, 503);
    });

    await expect(readMrLabelEvents({ ...CONFIG, fetchFn }))
      .rejects.toThrow("list label events on !3: 503");
    expect(attempts).toBe(1);
  });

  it("retries a connection-level failure under the policy", async () => {
    let attempts = 0;
    const { fetchFn } = stub((url) => {
      attempts += 1;
      if (attempts === 1) throw new TypeError("fetch failed");
      return json(url.includes("/resource_label_events") ? [LABEL_EVENT] : []);
    });

    const rows = await readMrLabelEvents({
      ...CONFIG,
      fetchFn,
      patience: patience(),
    });
    expect(attempts).toBe(2);
    expect(rows).toHaveLength(1);
  });

  it("retries a stalled attempt the budget aborted, and surfaces it with no policy", async () => {
    // A stub that honours the abort signal: GitLab never answers, and
    // `gitlabFetch`'s named budget ends the attempt with a TimeoutError that
    // carries neither a status nor a network word.
    const hang = (init: RequestInit) =>
      new Promise<Response>((_, reject) => {
        const signal = init.signal as AbortSignal | undefined;
        signal?.addEventListener("abort", () => {
          const reason: unknown = signal.reason;
          reject(reason instanceof Error ? reason : new Error("aborted"));
        });
      });

    let attempts = 0;
    const retried = (async (
      _input: string | URL | Request,
      init: RequestInit = {},
    ) => {
      attempts += 1;
      if (attempts === 1) return await hang(init);
      return json([LABEL_EVENT]);
    }) as typeof fetch;

    const rows = await readMrLabelEvents({
      ...CONFIG,
      fetchFn: retried,
      timeoutMs: 5,
      patience: patience(),
    });
    expect(attempts).toBe(2);
    expect(rows).toHaveLength(1);

    let once = 0;
    const surfaced = (async (
      _input: string | URL | Request,
      init: RequestInit = {},
    ) => {
      once += 1;
      return await hang(init);
    }) as typeof fetch;

    await expect(
      readMrLabelEvents({ ...CONFIG, fetchFn: surfaced, timeoutMs: 5 }),
    ).rejects.toMatchObject({ name: "TimeoutError" });
    expect(once).toBe(1);
  });
});

describe("readMr reads name what they read", () => {
  it("carries the status and the body, with the read in the line", async () => {
    const { fetchFn } = stub(() =>
      new Response("upstream down", { status: 503 })
    );

    const error = await readMrLabelEvents({ ...CONFIG, fetchFn }).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(
      "list label events on !3: 503 upstream down",
    );
    expect((error as { status?: number }).status).toBe(503);
  });

  it("names the discussions and the snapshot reads too", async () => {
    const discussions = stub((url) =>
      url.includes("/discussions")
        ? new Response("boom", { status: 500 })
        : json([])
    );
    await expect(
      readMrContext({ ...CONFIG, fetchFn: discussions.fetchFn }),
    ).rejects.toThrow("list discussions on !3: 500 boom");

    const snapshot = stub(() => new Response("nope", { status: 500 }));
    await expect(readMrSnapshot({ ...CONFIG, fetchFn: snapshot.fetchFn }))
      .rejects.toThrow("read !3: 500 nope");

    const commits = stub((url) =>
      url.includes("/commits")
        ? new Response("nope", { status: 500 })
        : json([])
    );
    await expect(
      readMrContext({ ...CONFIG, fetchFn: commits.fetchFn }),
    ).rejects.toThrow("list commits on !3: 500 nope");
  });
});
