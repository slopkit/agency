import { describe, expect, it } from "vitest";
import { sleep, TIMED_OUT, raceTimeout } from "./timeout.ts";

describe("sleep", () => {
  it("resolves after the wait", async () => {
    await expect(sleep(1)).resolves.toBeUndefined();
  });
});

describe("raceTimeout", () => {
  it("answers the task's value when it settles first", async () => {
    await expect(raceTimeout(async () => "done", 50)).resolves.toBe("done");
  });

  it("answers the sentinel when the task outlives the bound", async () => {
    const slow = async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return "late";
    };
    await expect(raceTimeout(slow, 1)).resolves.toBe(TIMED_OUT);
  });

  it("passes a rejection through unchanged", async () => {
    await expect(
      raceTimeout(async () => {
        throw new Error("provider said no");
      }, 50),
    ).rejects.toThrow("provider said no");
  });

  it("does not surface a rejection that arrives after the sentinel", async () => {
    // The abandoned task fails after the race is decided; the process must see
    // nothing, which is what "handled by the race" means in practice.
    const rejected: unknown[] = [];
    const onRejection = (reason: unknown) => rejected.push(reason);
    process.on("unhandledRejection", onRejection);
    try {
      const late = async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        throw new Error("too late");
      };
      await expect(raceTimeout(late, 1)).resolves.toBe(TIMED_OUT);
      await new Promise((resolve) => setTimeout(resolve, 40));
      expect(rejected).toEqual([]);
    } finally {
      process.off("unhandledRejection", onRejection);
    }
  });
});
