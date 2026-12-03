import { describe, expect, it } from "vitest";
import {
  isTransientGitLabError,
  isTransientHttpStatus,
  retryDelayMs,
  withRetry,
} from "./retry.ts";

describe("isTransientHttpStatus", () => {
  it("treats 5xx and 429 as transient", () => {
    expect(isTransientHttpStatus(503)).toBe(true);
    expect(isTransientHttpStatus(500)).toBe(true);
    expect(isTransientHttpStatus(429)).toBe(true);
    expect(isTransientHttpStatus(520)).toBe(true);
  });

  it("keeps client errors permanent", () => {
    expect(isTransientHttpStatus(404)).toBe(false);
    expect(isTransientHttpStatus(400)).toBe(false);
    expect(isTransientHttpStatus(401)).toBe(false);
  });
});

describe("isTransientGitLabError", () => {
  it("recognizes GitLab and Cloudflare outage messages", () => {
    expect(
      isTransientGitLabError(
        new Error("GET /projects/1 → 503: no available server"),
      ),
    ).toBe(true);
    expect(
      isTransientGitLabError(new Error("list hooks: 503 no available server")),
    ).toBe(true);
    expect(
      isTransientGitLabError(new Error("fetch failed")),
    ).toBe(true);
    expect(isTransientGitLabError(new Error("connect ECONNREFUSED"))).toBe(
      true,
    );
  });

  it("classifies a failure that carries a status by that status", () => {
    // `gitlabRequest` throws with the status as a field; a body that merely
    // mentions a number must not decide the retry either way.
    expect(
      isTransientGitLabError(
        Object.assign(new Error("list rows: 503"), { status: 503 }),
      ),
    ).toBe(true);
    expect(
      isTransientGitLabError(
        Object.assign(new Error("list rows: 500 upstream said 503"), {
          status: 404,
        }),
      ),
    ).toBe(false);
  });

  it("treats a request the shared budget aborted as transient", () => {
    // `AbortSignal.timeout` rejects with a TimeoutError carrying no status and
    // no network word: the one stall a wake's retry exists to outlast.
    expect(
      isTransientGitLabError(new DOMException("timed out", "TimeoutError")),
    ).toBe(true);
    expect(
      isTransientGitLabError(new DOMException("aborted", "AbortError")),
    ).toBe(true);
  });

  it("does not retry ordinary API errors", () => {
    expect(isTransientGitLabError(new Error("merge !1: 404 Not Found"))).toBe(
      false,
    );
    expect(isTransientGitLabError(new Error("assertion failed"))).toBe(false);
    expect(isTransientGitLabError(null)).toBe(false);
  });
});

describe("retryDelayMs", () => {
  it("backs off exponentially up to the cap", () => {
    expect(retryDelayMs(1, 1_000, 15_000)).toBe(1_000);
    expect(retryDelayMs(2, 1_000, 15_000)).toBe(2_000);
    expect(retryDelayMs(3, 1_000, 15_000)).toBe(4_000);
    expect(retryDelayMs(6, 1_000, 15_000)).toBe(15_000);
  });
});

describe("withRetry", () => {
  it("retries a transient failure and returns the value", async () => {
    let attempts = 0;
    const value = await withRetry(
      async () => {
        attempts += 1;
        if (attempts < 3) throw new Error("GET x → 503");
        return "ok";
      },
      { sleep: async () => {} },
    );
    expect(value).toBe("ok");
    expect(attempts).toBe(3);
  });

  it("does not retry a permanent failure", async () => {
    let attempts = 0;
    await expect(
      withRetry(
        async () => {
          attempts += 1;
          throw new Error("GET x → 404");
        },
        { sleep: async () => {} },
      ),
    ).rejects.toThrow(/404/);
    expect(attempts).toBe(1);
  });

  it("stops after attempts are exhausted", async () => {
    let attempts = 0;
    await expect(
      withRetry(
        async () => {
          attempts += 1;
          throw new Error("GET x → 503");
        },
        { attempts: 3, sleep: async () => {} },
      ),
    ).rejects.toThrow(/503/);
    expect(attempts).toBe(3);
  });

  it("stops when maxElapsedMs is reached", async () => {
    let clock = 0;
    let attempts = 0;
    await expect(
      withRetry(
        async () => {
          attempts += 1;
          throw new Error("GET x → 503");
        },
        {
          attempts: 20,
          maxElapsedMs: 5_000,
          now: () => clock,
          sleep: async (ms) => {
            clock += ms;
          },
        },
      ),
    ).rejects.toThrow(/503/);
    expect(attempts).toBeLessThan(20);
    expect(clock).toBeGreaterThanOrEqual(5_000);
  });
});
