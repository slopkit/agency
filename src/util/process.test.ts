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

  it("gives a child that reads stdin EOF instead of an open pipe", async () => {
    const result = await runProcess(
      process.execPath,
      ["-e", "process.stdin.resume(); process.stdin.on('end', () => process.stdout.write('eof'))"],
      process.cwd(),
      { timeoutMs: 2000 },
    );
    expect(result).toEqual({ code: 0, stdout: "eof", stderr: "" });
  });

  it("bounds a timed-out command even when a grandchild holds the output pipe", async () => {
    const started = Date.now();
    const result = await runProcess(
      "sh",
      ["-c", "sleep 5; echo done"],
      process.cwd(),
      { timeoutMs: 200 },
    );
    expect(Date.now() - started).toBeLessThan(2000);
    expect(result.code).toBe(124);
    expect(result.stderr).toContain("timed out after 200ms");
  });
});
