import { describe, expect, it } from "vitest";
import { runProcess } from "./process.ts";

describe("runProcess", () => {
  it("collects stdout and the exit code", async () => {
    const result = await runProcess(
      process.execPath,
      ["-e", "process.stdout.write('hello')"],
      process.cwd(),
    );
    expect(result).toEqual({ code: 0, stdout: "hello", stderr: "" });
  });

  it("rejects instead of emitting an unhandled error for a missing binary", async () => {
    await expect(
      runProcess("kit-missing-binary-for-test", [], process.cwd()),
    ).rejects.toMatchObject({ code: "ENOENT" });
  });
});
