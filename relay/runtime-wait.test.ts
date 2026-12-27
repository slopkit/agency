import { afterEach, describe, expect, it, vi } from "vitest";
import { abandonWaitingWakes, resetWakeWaits, waitForRuntime } from "./runtime-wait.ts";

const away = () =>
  Promise.reject(Object.assign(new Error("trigger failed: 503"), { status: 503 }));

afterEach(() => {
  vi.useRealTimers();
  resetWakeWaits();
});

describe("abandonWaitingWakes", () => {
  it("ends every wait with a reason the failure note can carry", async () => {
    vi.useFakeTimers();
    const outcomes = Promise.allSettled([
      waitForRuntime("a", away, { log: () => {} }),
      waitForRuntime("b", away, { log: () => {} }),
    ]);
    await vi.advanceTimersByTimeAsync(0);
    expect(abandonWaitingWakes()).toBe(2);
    for (const outcome of await outcomes) {
      expect(outcome).toMatchObject({
        status: "rejected",
        reason: {
          message: "trigger failed: 503; the relay restarted before it could try again",
        },
      });
    }
    expect(abandonWaitingWakes()).toBe(0);
  });

  it("refuses a wait that would start after the relay was told to stop", async () => {
    expect(abandonWaitingWakes()).toBe(0);
    await expect(waitForRuntime("late", away, { log: () => {} })).rejects.toThrow(
      "trigger failed: 503; the relay restarted before it could try again",
    );
  });

  it("forgets a wait that ended by itself", async () => {
    vi.useFakeTimers();
    let calls = 0;
    const done = waitForRuntime(
      "a",
      () => (++calls === 1 ? away() : Promise.resolve("ok")),
      { log: () => {} },
    );
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(done).resolves.toBe("ok");
    expect(abandonWaitingWakes()).toBe(0);
  });
});
