import { describe, expect, it } from "vitest";
import {
  dispatchErrorStatus,
  isRetryableDispatchError,
  withDispatchRetry,
} from "./dispatch-retry.ts";

/** The supervisor's own error shape: a message and a numeric `status`. */
function httpError(status: number): Error {
  return Object.assign(
    new Error(`GET session x failed: ${status} Service Unavailable`),
    { status },
  );
}

/** A recorder for the injected sleep and log. */
function recorder() {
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
      log: (line: string) => {
        logs.push(line);
      },
    },
  };
}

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

describe("withDispatchRetry", () => {
  it("retries a 522 and resolves on the second attempt", async () => {
    const { opts, sleeps, logs } = recorder();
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
    expect(sleeps).toEqual([10_000]);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("attempt 1/3");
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
    expect(sleeps).toEqual([10_000]);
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

  it("throws the third 522 after two logged waits", async () => {
    const { opts, sleeps, logs } = recorder();
    let calls = 0;
    await expect(
      withDispatchRetry(
        "steward-daily",
        () => {
          calls++;
          return Promise.reject(httpError(522));
        },
        opts,
      ),
    ).rejects.toThrow(/522/);
    expect(calls).toBe(3);
    expect(sleeps).toEqual([10_000, 30_000]);
    expect(logs).toHaveLength(2);
  });

  it("honours a custom attempt count", async () => {
    const { opts, sleeps } = recorder();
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
    expect(sleeps).toEqual([10_000]);
  });
});
