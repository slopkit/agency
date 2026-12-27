import { describe, expect, it } from "vitest";
import {
  DELAY_BOUNDS_MS,
  DISPATCH_BUDGET_MS,
  dispatchDelayMs,
  dispatchErrorStatus,
  isRetryableDispatchError,
  isRuntimeUnreachable,
  withDispatchRetry,
} from "./dispatch-retry.ts";

/** The supervisor's own error shape: a message and a numeric `status`. */
function httpError(status: number): Error {
  return Object.assign(
    new Error(`GET session x failed: ${status} Service Unavailable`),
    { status },
  );
}

/** A recorder for the injected sleep, jitter, and log. */
function recorder(random: () => number = Math.random) {
  const sleeps: number[] = [];
  const logs: string[] = [];
  return {
    sleeps,
    logs,
    opts: {
      sleep: (ms: number) => {
        sleeps.push(ms);
        return Promise.resolve();
      },
      random,
      log: (line: string) => {
        logs.push(line);
      },
    },
  };
}

const budgetMin = 3 * 60_000 + 20_000;
const budgetMax = 6 * 60_000 + 40_000;

describe("dispatchErrorStatus", () => {
  it("reads the numeric status field", () => {
    expect(dispatchErrorStatus(httpError(522))).toBe(522);
  });

  it("falls back to the message when the field is gone", () => {
    // A newer client that drops the field would otherwise turn the retry off
    // silently; this is the regression that case would cause.
    expect(
      dispatchErrorStatus(new Error("GET session x failed: 503 no upstream")),
    ).toBe(503);
  });

  it("is null for an error that carries neither", () => {
    expect(dispatchErrorStatus(new TypeError("fetch failed"))).toBeNull();
    expect(dispatchErrorStatus("boom")).toBeNull();
    expect(dispatchErrorStatus(Object.assign(new Error("x"), { status: "522" })))
      .toBeNull();
  });
});

describe("isRetryableDispatchError", () => {
  it("retries an edge answer, not a request refusal", () => {
    expect(isRetryableDispatchError(httpError(522))).toBe(true);
    expect(isRetryableDispatchError(httpError(429))).toBe(true);
    expect(isRetryableDispatchError(httpError(401))).toBe(false);
    expect(isRetryableDispatchError(httpError(404))).toBe(false);
  });
});

describe("the dispatch budget", () => {
  it("spans a rollout: 3:20 to 6:40 of waiting across six calls", () => {
    expect(DELAY_BOUNDS_MS).toHaveLength(5);
    expect(DISPATCH_BUDGET_MS).toEqual({ min: budgetMin, max: budgetMax });
  });

  it("jitters each wait inside its own step's upper half", () => {
    DELAY_BOUNDS_MS.forEach(([low, high], index) => {
      expect(dispatchDelayMs(index + 1, () => 0)).toBe(low);
      expect(dispatchDelayMs(index + 1, () => 1)).toBe(high);
      expect(dispatchDelayMs(index + 1, () => 0.5)).toBeGreaterThanOrEqual(low);
      expect(dispatchDelayMs(index + 1, () => 0.5)).toBeLessThanOrEqual(high);
      // The upper half: a wait never exceeds its step and never dips below it.
      expect(high - low).toBe(low);
    });
  });
});

describe("withDispatchRetry", () => {
  it("makes six calls by default and waits between each pair", async () => {
    // The failure this catches: extending the delay series while leaving the
    // old attempt count in place, which truncates the budget back to 40 s and
    // leaves every other assertion looking satisfied.
    const { opts, sleeps } = recorder();
    let calls = 0;
    await expect(
      withDispatchRetry(
        "steward-daily",
        () => {
          calls++;
          return Promise.reject(httpError(503));
        },
        opts,
      ),
    ).rejects.toThrow(/503/);
    expect(calls).toBe(DELAY_BOUNDS_MS.length + 1);
    expect(sleeps).toHaveLength(calls - 1);
  });

  it("keeps every wait inside its bounds and the total inside 3:20–6:40", async () => {
    const { opts, sleeps } = recorder();
    await expect(
      withDispatchRetry("steward-daily", () => Promise.reject(httpError(503)), opts),
    ).rejects.toThrow(/503/);
    sleeps.forEach((ms, index) => {
      const [low, high] = DELAY_BOUNDS_MS[index];
      expect(ms).toBeGreaterThanOrEqual(low);
      expect(ms).toBeLessThanOrEqual(high);
    });
    const total = sleeps.reduce((sum, ms) => sum + ms, 0);
    expect(total).toBeGreaterThanOrEqual(budgetMin);
    expect(total).toBeLessThanOrEqual(budgetMax);
  });

  it("keeps the attempt count and the call it was waiting on in the log", async () => {
    const { opts, logs } = recorder();
    await expect(
      withDispatchRetry("janitor-daily", () => Promise.reject(httpError(503)), opts),
    ).rejects.toThrow(/503/);
    expect(logs).toHaveLength(DELAY_BOUNDS_MS.length);
    expect(logs[0]).toContain("janitor-daily: attempt 1/6 failed status=503");
    expect(logs[4]).toContain("attempt 5/6");
    // A reader of the trace can tell which read was waiting, not just that one was.
    expect(logs[0]).toMatch(/retrying in \d+s$/);
  });

  it("retries a 522 and resolves on the second attempt", async () => {
    const { opts, sleeps, logs } = recorder(() => 0);
    let calls = 0;
    const out = await withDispatchRetry(
      "steward-daily",
      () => {
        calls++;
        return calls === 1 ? Promise.reject(httpError(522)) : Promise.resolve("ok");
      },
      opts,
    );
    expect(out).toBe("ok");
    expect(calls).toBe(2);
    expect(sleeps).toEqual([5_000]);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("attempt 1/6");
    expect(logs[0]).toContain("status=522");
  });

  it("retries the message-only shape the same way", async () => {
    const { opts, sleeps } = recorder();
    let calls = 0;
    await withDispatchRetry(
      "steward-daily",
      () => {
        calls++;
        return calls === 1
          ? Promise.reject(new Error("GET session x failed: 522 520 origin down"))
          : Promise.resolve("ok");
      },
      opts,
    );
    expect(calls).toBe(2);
    expect(sleeps).toHaveLength(1);
  });

  it("rethrows a 401 on the first attempt with no sleep and no log", async () => {
    const { opts, sleeps, logs } = recorder();
    let calls = 0;
    await expect(
      withDispatchRetry(
        "steward-daily",
        () => {
          calls++;
          return Promise.reject(httpError(401));
        },
        opts,
      ),
    ).rejects.toThrow(/401/);
    expect(calls).toBe(1);
    expect(sleeps).toEqual([]);
    expect(logs).toEqual([]);
  });

  it("rethrows a non-HTTP error on the first attempt", async () => {
    const { opts, sleeps } = recorder();
    let calls = 0;
    await expect(
      withDispatchRetry(
        "steward-daily",
        () => {
          calls++;
          return Promise.reject(new TypeError("fetch failed"));
        },
        opts,
      ),
    ).rejects.toThrow(/fetch failed/);
    expect(calls).toBe(1);
    expect(sleeps).toEqual([]);
  });

  it("tells a runtime that took nothing from an answer lost on the way back", () => {
    for (const status of [503, 521, 522, 523]) {
      expect(isRuntimeUnreachable(httpError(status))).toBe(true);
    }
    for (const status of [401, 409, 500, 502, 504, 520, 524]) {
      expect(isRuntimeUnreachable(httpError(status))).toBe(false);
    }
    const network = (code: string) =>
      new TypeError("fetch failed", { cause: Object.assign(new Error(code), { code }) });
    expect(isRuntimeUnreachable(network("ECONNREFUSED"))).toBe(true);
    // Both can follow a request the runtime read and is still working on.
    expect(isRuntimeUnreachable(network("ECONNRESET"))).toBe(false);
    expect(isRuntimeUnreachable(network("UND_ERR_HEADERS_TIMEOUT"))).toBe(false);
    expect(isRuntimeUnreachable(new TypeError("fetch failed"))).toBe(false);
  });

  it("honours a custom attempt count and takes its waits from the series", async () => {
    const { opts, sleeps } = recorder(() => 0);
    let calls = 0;
    await expect(
      withDispatchRetry(
        "steward-daily",
        () => {
          calls++;
          return Promise.reject(httpError(503));
        },
        { ...opts, attempts: 2 },
      ),
    ).rejects.toThrow(/503/);
    expect(calls).toBe(2);
    expect(sleeps).toEqual([DELAY_BOUNDS_MS[0][0]]);
  });
});
