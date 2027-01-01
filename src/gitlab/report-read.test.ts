import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { accessGet } from "../integration/agent-access.ts";
import { createGitLabClient } from "./client.ts";
import {
  GitLabRequestError,
  gitlabFetch,
  gitlabPages,
  gitlabRequest,
} from "./http.ts";
import {
  createReportReadRetry,
  reportReadWaitMs,
} from "./report-read.ts";

const API_URL = "https://gitlab.example/api/v4";
const TOKEN = "glpat-secret";

function policy(random = () => 0.5) {
  const lines: string[] = [];
  const waits: number[] = [];
  const retry = createReportReadRetry({
    log: (line) => lines.push(line),
    sleep: async (ms) => {
      waits.push(ms);
    },
    random,
  });
  return { retry, lines, waits };
}

function timeoutError(message = "The operation was aborted due to timeout") {
  const error = new Error(message);
  error.name = "TimeoutError";
  return error;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("a report read retries a transient failure", () => {
  it("retries a timed-out read once with a fresh request budget and lets it finish", async () => {
    const { retry, lines, waits } = policy();
    const signals: AbortSignal[] = [];
    let calls = 0;
    const fetchFn = ((_input: string | URL | Request, init?: RequestInit) => {
      calls += 1;
      const signal = init?.signal;
      if (signal) signals.push(signal);
      if (calls === 1) {
        return new Promise<Response>((_resolve, reject) => {
          signal?.addEventListener("abort", () => {
            const reason: unknown = signal.reason;
            reject(
              reason instanceof Error ? reason : new Error("aborted"),
            );
          });
        });
      }
      return Promise.resolve(json({ id: 1 }));
    }) as typeof fetch;

    const body = await gitlabRequest<{ id: number }>({
      apiUrl: API_URL,
      token: TOKEN,
      path: "/projects/1",
      error: "get project",
      timeoutMs: 10,
      fetchFn,
      retry,
    });

    expect(body).toEqual({ id: 1 });
    expect(calls).toBe(2);
    expect(signals).toHaveLength(2);
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);
    expect(signals[1]).not.toBe(signals[0]);
    expect(waits).toEqual([2_500]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("get project");
    expect(lines[0]).toContain("attempt 1/3");
    expect(lines[0]).toContain("aborted due to timeout");
    expect(lines[0]).toContain("waiting 2500ms");
  });

  it("gives up after three timed-out attempts, naming call, attempts and failure", async () => {
    const { retry, lines, waits } = policy();
    let calls = 0;
    const fetchFn = (async () => {
      calls += 1;
      throw timeoutError();
    }) as unknown as typeof fetch;

    let message = "";
    try {
      await gitlabRequest({
        apiUrl: API_URL,
        token: TOKEN,
        path: "/projects/1/hooks",
        error: "list hooks of 1",
        fetchFn,
        retry,
      });
      throw new Error("expected failure");
    } catch (error) {
      expect(error).toBeInstanceOf(GitLabRequestError);
      message = (error as Error).message;
    }

    expect(calls).toBe(3);
    expect(waits).toEqual([2_500, 8_500]);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(/attempt 1\/3/);
    expect(lines[1]).toMatch(/attempt 2\/3/);
    expect(message).toContain("list hooks of 1");
    expect(message).toContain("aborted due to timeout");
    expect(message).toContain("(after 3 attempts)");
    expect(retry.exhausted).toBe(true);
  });

  it("retries 503 and succeeds; one trace line names call, attempt, failure and wait", async () => {
    const { retry, lines, waits } = policy();
    let calls = 0;
    const fetchFn = (async () => {
      calls += 1;
      return calls === 1
        ? new Response("busy", { status: 503, statusText: "Service Unavailable" })
        : json({ ok: true });
    }) as unknown as typeof fetch;

    const body = await gitlabRequest<{ ok: boolean }>({
      apiUrl: API_URL,
      token: TOKEN,
      path: "/groups/slopkit/projects",
      error: "list slopkit projects",
      fetchFn,
      retry,
    });

    expect(body).toEqual({ ok: true });
    expect(calls).toBe(2);
    expect(waits).toEqual([2_500]);
    expect(lines).toEqual([
      "gitlab read retry: list slopkit projects attempt 1/3" +
      " failed with 503 Service Unavailable; waiting 2500ms",
    ]);
  });

  it("answers the reader with the last 503 after three attempts and names the attempts", async () => {
    const { retry, lines, waits } = policy();
    let calls = 0;
    const fetchFn = (async () => {
      calls += 1;
      return new Response("busy", { status: 503 });
    }) as unknown as typeof fetch;

    let message = "";
    try {
      await gitlabRequest({
        apiUrl: API_URL,
        token: TOKEN,
        path: "/projects/1",
        error: "get project",
        fetchFn,
        retry,
      });
      throw new Error("expected failure");
    } catch (error) {
      message = (error as Error).message;
    }

    expect(calls).toBe(3);
    expect(waits).toEqual([2_500, 8_500]);
    expect(lines).toHaveLength(2);
    expect(message).toContain("get project: 503 busy");
    expect(message).toContain("(after 3 attempts)");
  });

  it("retries a 503 on a read whose caller swallows the status", async () => {
    const { retry, lines, waits } = policy();
    let calls = 0;
    const fetchFn = (async () => {
      calls += 1;
      return calls < 3
        ? new Response("{}", { status: 503 })
        : json({ id: 7 });
    }) as unknown as typeof fetch;

    const answer = await accessGet(
      { apiUrl: API_URL, token: TOKEN, fetchFn, retry },
      "/groups/slopkit/variables/KIT_TOKEN",
    );

    expect(answer.status).toBe(200);
    expect(answer).toEqual({ status: 200, json: { id: 7 }, attempts: 3 });
    expect(calls).toBe(3);
    expect(waits).toEqual([2_500, 8_500]);
    expect(lines).toHaveLength(2);
  });

  it("returns the raw 503 with its attempt count after three attempts", async () => {
    const { retry, waits } = policy();
    let calls = 0;
    const fetchFn = (async () => {
      calls += 1;
      return new Response("busy", { status: 503 });
    }) as unknown as typeof fetch;

    const answer = await accessGet(
      { apiUrl: API_URL, token: TOKEN, fetchFn, retry },
      "/groups/slopkit/variables/KIT_TOKEN",
    );

    expect(answer).toEqual({ status: 503, json: null, attempts: 3 });
    expect(calls).toBe(3);
    expect(waits).toEqual([2_500, 8_500]);
    expect(retry.exhausted).toBe(true);
  });

  it("retries 429, 502 and 504 like 503, and a later page of a listing too", async () => {
    for (const status of [429, 502, 504]) {
      const { retry, waits } = policy();
      let calls = 0;
      const fetchFn = (async () => {
        calls += 1;
        return calls === 1
          ? new Response("busy", { status })
          : json({ ok: true });
      }) as unknown as typeof fetch;
      await gitlabRequest({
        apiUrl: API_URL,
        token: TOKEN,
        path: "/projects/1",
        error: "get project",
        fetchFn,
        retry,
      });
      expect(calls).toBe(2);
      expect(waits).toEqual([2_500]);
    }

    const { retry, lines, waits } = policy();
    let calls = 0;
    const fetchFn = (async () => {
      calls += 1;
      return calls === 1
        ? new Response("busy", { status: 503 })
        : json([]);
    }) as unknown as typeof fetch;
    const page = await gitlabPages<{ id: number }>({
      apiUrl: API_URL,
      token: TOKEN,
      path: "/projects",
      pageSize: 100,
      error: "list projects",
      fetchFn,
      retry,
    });
    expect(page.items).toEqual([]);
    expect(calls).toBe(2);
    expect(waits).toEqual([2_500]);
    expect(lines[0]).toContain("list projects");
  });
});

describe("a report read does not retry a permanent answer or a write", () => {
  it("answers 404 and 500 once, without a retry trace or wait", async () => {
    for (const status of [404, 500]) {
      const { retry, lines, waits } = policy();
      let calls = 0;
      const fetchFn = (async () => {
        calls += 1;
        return new Response("no", { status });
      }) as unknown as typeof fetch;

      let message = "";
      try {
        await gitlabRequest({
          apiUrl: API_URL,
          token: TOKEN,
          path: "/projects/1",
          error: "get project",
          fetchFn,
          retry,
        });
        throw new Error("expected failure");
      } catch (error) {
        message = (error as Error).message;
      }
      expect(calls).toBe(1);
      expect(waits).toEqual([]);
      expect(lines).toEqual([]);
      expect(message).toBe(`get project: ${status} no`);
      expect(retry.exhausted).toBe(false);
    }
  });

  it("attempts a write refused with a retryable status or a timeout exactly once", async () => {
    const { retry, lines, waits } = policy();
    let calls = 0;
    const refusing = (async () => {
      calls += 1;
      return new Response("busy", { status: 503 });
    }) as unknown as typeof fetch;
    const client = createGitLabClient({
      apiUrl: API_URL,
      projectId: "1",
      token: TOKEN,
      fetchFn: refusing,
      retry,
    });

    await expect(
      client.createIssue({ title: "t", description: "d" }),
    ).rejects.toThrow(/create issue: 503 busy/);
    expect(calls).toBe(1);
    expect(waits).toEqual([]);
    expect(lines).toEqual([]);

    let timeouts = 0;
    const timingOut = (async (
      _input: string | URL | Request,
      init?: RequestInit,
    ) => {
      timeouts += 1;
      expect(init?.method).toBe("POST");
      throw timeoutError();
    }) as unknown as typeof fetch;
    const second = createGitLabClient({
      apiUrl: API_URL,
      projectId: "1",
      token: TOKEN,
      fetchFn: timingOut,
      retry,
    });
    await expect(
      second.createIssue({ title: "t", description: "d" }),
    ).rejects.toThrow(/aborted due to timeout/);
    expect(timeouts).toBe(1);
  });

  it("makes the rest of the run's reads one attempt after a read exhausts its retries", async () => {
    const { retry, lines, waits } = policy();
    let calls = 0;
    const fetchFn = (async () => {
      calls += 1;
      return new Response("busy", { status: 503 });
    }) as unknown as typeof fetch;

    await accessGet(
      { apiUrl: API_URL, token: TOKEN, fetchFn, retry },
      "/first",
    );
    expect(calls).toBe(3);
    expect(retry.exhausted).toBe(true);

    const answer = await accessGet(
      { apiUrl: API_URL, token: TOKEN, fetchFn, retry },
      "/second",
    );
    expect(calls).toBe(4);
    expect(answer.status).toBe(503);
    expect(answer.attempts).toBe(1);
    expect(waits).toEqual([2_500, 8_500]);
    expect(lines).toHaveLength(2);
  });
});

describe("the retry waits, jitter and trace stay bounded and secret-free", () => {
  it("waits about 2 s then 8 s, each jittered by up to 1 s", () => {
    expect(reportReadWaitMs(createReportReadRetry({ random: () => 0 }), 1))
      .toBe(2_000);
    expect(reportReadWaitMs(createReportReadRetry({ random: () => 0.5 }), 1))
      .toBe(2_500);
    expect(reportReadWaitMs(createReportReadRetry({ random: () => 1 }), 1))
      .toBe(3_000);
    expect(reportReadWaitMs(createReportReadRetry({ random: () => 0 }), 2))
      .toBe(8_000);
    expect(reportReadWaitMs(createReportReadRetry({ random: () => 1 }), 2))
      .toBe(9_000);
  });

  it("names the method and path when a read has no error prefix", async () => {
    const { retry } = policy();
    const fetchFn = (async () => {
      throw timeoutError();
    }) as unknown as typeof fetch;
    await expect(
      gitlabFetch({
        apiUrl: API_URL,
        token: TOKEN,
        path: "/projects/1/repository/branches/main",
        fetchFn,
        retry,
      }),
    ).rejects.toThrow(
      /GET \/projects\/1\/repository\/branches\/main: The operation was aborted due to timeout \(after 3 attempts\)/,
    );
  });

  it("keeps the token out of retry traces and the final failure message", async () => {
    const { retry, lines, waits } = policy();
    const echoed = (async (
      _input: string | URL | Request,
      init?: RequestInit,
    ) => {
      const header = ((init?.headers ?? {}) as Record<string, string>)[
        "PRIVATE-TOKEN"
      ];
      throw timeoutError(`timed out sending PRIVATE-TOKEN=${header}`);
    }) as unknown as typeof fetch;

    let message = "";
    try {
      await gitlabRequest({
        apiUrl: API_URL,
        token: TOKEN,
        path: "/projects/1",
        error: "get project",
        fetchFn: echoed,
        retry,
      });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("[redacted]");
    expect(message).not.toContain(TOKEN);
    expect(lines).toHaveLength(2);
    expect(lines.join("\n")).not.toContain(TOKEN);
    expect(lines[0]).toContain("[redacted]");
    expect(waits).toEqual([2_500, 8_500]);

    const bodyEcho = (async () =>
      new Response(`refused for ${TOKEN}`, { status: 503 })) as unknown as typeof fetch;
    const second = policy();
    let bodyMessage = "";
    try {
      await gitlabRequest({
        apiUrl: API_URL,
        token: TOKEN,
        path: "/projects/1",
        error: "get project",
        fetchFn: bodyEcho,
        retry: second.retry,
      });
    } catch (error) {
      bodyMessage = (error as Error).message;
    }
    expect(bodyMessage).not.toContain(TOKEN);
    expect(bodyMessage).toContain("[redacted]");
    expect(second.lines.join("\n")).not.toContain(TOKEN);

    const transport = (async () => {
      throw new Error(`connection reset while sending PRIVATE-TOKEN=${TOKEN}`);
    }) as unknown as typeof fetch;
    const third = policy();
    let transportMessage = "";
    try {
      await gitlabRequest({
        apiUrl: API_URL,
        token: TOKEN,
        path: "/projects/1",
        error: "get project",
        fetchFn: transport,
        retry: third.retry,
      });
    } catch (error) {
      transportMessage = (error as Error).message;
    }
    expect(transportMessage).not.toContain(TOKEN);
    expect(transportMessage).toContain("[redacted]");
    expect(third.waits).toEqual([]);
    expect(third.lines).toEqual([]);
  });
});

describe("the nightly reports take the retry rule from the shared read path", () => {
  const REPORTS = [
    "report-default-branch.ts",
    "report-identity-roster.ts",
    "report-stalled-merges.ts",
    "report-webhook-deliveries.ts",
  ];

  function code(name: string): string {
    return readFileSync(
      join(import.meta.dirname, "..", "..", "scripts", name),
      "utf8",
    )
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
  }

  it("gives every report the shared policy and none its own loop or status list", () => {
    for (const name of REPORTS) {
      const body = code(name);
      expect(body, name).toContain("createReportReadRetry");
      expect(body, name).not.toMatch(/withRetry\(|setTimeout\(/);
      expect(body, name).not.toMatch(/\b(?:429|502|503|504)\b/);
    }
  });
});

describe("a report read retries a timeout while the response body is arriving", () => {
  /** A response whose body hangs until the attempt's signal aborts. */
  function hangingBody(signal: AbortSignal | undefined): Response {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        signal?.addEventListener("abort", () => {
          const reason: unknown = signal.reason;
          controller.error(
            reason instanceof Error ? reason : new Error("aborted"),
          );
        });
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }

  it("retries a body-read timeout under a fresh signal and lets the read finish", async () => {
    const { retry, lines, waits } = policy();
    const signals: AbortSignal[] = [];
    let calls = 0;
    const fetchFn = ((_input: string | URL | Request, init?: RequestInit) => {
      calls += 1;
      const signal = init?.signal ?? undefined;
      if (signal) signals.push(signal);
      return Promise.resolve(
        calls === 1 ? hangingBody(signal) : json({ ok: true }),
      );
    }) as typeof fetch;

    const body = await gitlabRequest<{ ok: boolean }>({
      apiUrl: API_URL,
      token: TOKEN,
      path: "/projects/1",
      error: "get project",
      timeoutMs: 10,
      fetchFn,
      retry,
    });

    expect(body).toEqual({ ok: true });
    expect(calls).toBe(2);
    expect(signals).toHaveLength(2);
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);
    expect(signals[1]).not.toBe(signals[0]);
    expect(waits).toEqual([2_500]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("get project");
    expect(lines[0]).toContain("attempt 1/3");
    expect(lines[0]).toContain("aborted due to timeout");
    expect(lines[0]).toContain("waiting 2500ms");
  });

  it("names call, attempts and last failure when the body times out every time", async () => {
    const { retry, lines, waits } = policy();
    let calls = 0;
    const fetchFn = ((_input: string | URL | Request, init?: RequestInit) => {
      calls += 1;
      return Promise.resolve(hangingBody(init?.signal ?? undefined));
    }) as typeof fetch;

    await expect(
      gitlabRequest({
        apiUrl: API_URL,
        token: TOKEN,
        path: "/projects/1",
        error: "get project",
        timeoutMs: 5,
        fetchFn,
        retry,
      }),
    ).rejects.toThrow(
      /get project: The operation was aborted due to timeout \(after 3 attempts\)/,
    );
    expect(calls).toBe(3);
    expect(waits).toEqual([2_500, 8_500]);
    expect(lines).toHaveLength(2);
  });

  it("retries a timed-out page body and a timed-out token-column body", async () => {
    const pagePolicy = policy();
    let pageCalls = 0;
    const pageFetch = (async () => {
      pageCalls += 1;
      if (pageCalls === 1) {
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.error(timeoutError());
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return json([]);
    }) as unknown as typeof fetch;
    const page = await gitlabPages<{ id: number }>({
      apiUrl: API_URL,
      token: TOKEN,
      path: "/projects",
      pageSize: 100,
      error: "list projects",
      fetchFn: pageFetch,
      retry: pagePolicy.retry,
    });
    expect(page.items).toEqual([]);
    expect(pageCalls).toBe(2);
    expect(pagePolicy.lines[0]).toContain("list projects");
    expect(pagePolicy.lines[0]).toContain("attempt 1/3");

    const accessPolicy = policy();
    let accessCalls = 0;
    const accessFetch = (async () => {
      accessCalls += 1;
      if (accessCalls === 1) {
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.error(timeoutError());
            },
          }),
          { status: 200 },
        );
      }
      return json({ id: 7 });
    }) as unknown as typeof fetch;
    const answer = await accessGet(
      { apiUrl: API_URL, token: TOKEN, fetchFn: accessFetch, retry: accessPolicy.retry },
      "/groups/slopkit/variables/KIT_TOKEN",
    );
    expect(answer).toEqual({ status: 200, json: { id: 7 }, attempts: 2 });
    expect(accessCalls).toBe(2);
    expect(accessPolicy.waits).toEqual([2_500]);
    expect(accessPolicy.lines[0]).toContain(
      "GET /groups/slopkit/variables/KIT_TOKEN",
    );
  });

  it("retries a timed-out notes body through the report client", async () => {
    const { retry, lines, waits } = policy();
    let calls = 0;
    const fetchFn = (async () => {
      calls += 1;
      if (calls === 1) {
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.error(timeoutError());
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return json([{
        id: 1,
        body: "work done",
        system: false,
        created_at: "2026-01-01T09:00:00Z",
      }]);
    }) as unknown as typeof fetch;
    const client = createGitLabClient({
      apiUrl: API_URL,
      projectId: "1",
      token: TOKEN,
      fetchFn,
      retry,
    });

    const notes = await client.listMrNotesSince(
      9,
      "2025-12-31T00:00:00Z",
    );
    expect(notes).toHaveLength(1);
    expect(calls).toBe(2);
    expect(waits).toEqual([2_500]);
    expect(lines[0]).toContain("list notes on !9");
    expect(lines[0]).toContain("attempt 1/3");
  });
});
