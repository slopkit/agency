import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { local } from "@flue/runtime/node";
import { BACKGROUND_NOTE, sessionShell } from "./session-shell.ts";

let dir: string;
const pids: number[] = [];

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "session-shell-"));
});

afterEach(async () => {
  for (const pid of pids.splice(0)) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
  await rm(dir, { recursive: true, force: true });
});

function shell(env: Record<string, string | undefined> = {}) {
  return sessionShell({ cwd: dir, env }).createSandbox({ id: "test" });
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

async function pidIn(file: string): Promise<number> {
  const pid = Number(await readFile(join(dir, file), "utf8"));
  expect(pid).toBeGreaterThan(1);
  pids.push(pid);
  return pid;
}

describe("sessionShell", () => {
  it("returns while a server started in a background list keeps running", async () => {
    const started = Date.now();
    // The shape that hung the tester of slopkit/roast!52: the redirection is
    // the server's, and the subshell around `cd … &&` keeps the pipes.
    const result = await (await shell()).exec(
      `cd ${dir} && nohup sleep 60 > server.log 2>&1 &\necho $! > server.pid\nsleep 0.1; echo started`,
    );
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("started\n");
    expect(result.stderr).toBe(BACKGROUND_NOTE);
    expect(alive(await pidIn("server.pid"))).toBe(true);
  });

  it("does not wait for a background process that keeps writing, nor break it", async () => {
    const started = Date.now();
    const result = await (await shell()).exec(
      `(for i in $(seq 100); do echo tick; echo $i > ticks; sleep 0.1; done) &\necho $! > loop.pid`,
    );
    expect(Date.now() - started).toBeLessThan(8_000);
    expect(result.stdout).toContain("tick");
    const pid = await pidIn("loop.pid");
    const before = Number(await readFile(join(dir, "ticks"), "utf8"));
    await new Promise((done) => setTimeout(done, 500));
    expect(alive(pid)).toBe(true);
    expect(Number(await readFile(join(dir, "ticks"), "utf8"))).toBeGreaterThan(before);
  });

  it("returns a plain command's whole output and exit code without a note", async () => {
    const result = await (await shell()).exec("seq 200000; echo oops >&2; exit 3");
    expect(result.stdout.endsWith("\n199999\n200000\n")).toBe(true);
    expect(result.stdout.split("\n")).toHaveLength(200_001);
    expect(result.stderr).toBe("oops\n");
    expect(result.exitCode).toBe(3);
  });

  it("does not stop a background process that floods the output after the end", async () => {
    const result = await (await shell()).exec("yes & echo $! > yes.pid");
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe(BACKGROUND_NOTE);
    expect(alive(await pidIn("yes.pid"))).toBe(true);
  });

  it("keeps the result and the background process when the time limit falls in the wait", async () => {
    // As Flue's bash tool calls it: the caller's signal carries the same limit.
    const result = await (await shell()).exec(
      `(while :; do echo tick; sleep 0.1; done) &\necho $! > loop.pid; echo done`,
      { timeoutMs: 1_500, signal: AbortSignal.timeout(1_500) },
    );
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("done");
    expect(result.stderr).toBe(BACKGROUND_NOTE);
    await new Promise((done) => setTimeout(done, 500));
    expect(alive(await pidIn("loop.pid"))).toBe(true);
  });

  it("stops the command and its children at the time limit", async () => {
    const started = Date.now();
    const result = await (await shell()).exec(
      "sleep 60 & echo $! > child.pid; echo before; wait",
      { timeoutMs: 300 },
    );
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(result.exitCode).toBe(124);
    expect(result.stdout).toBe("before\n");
    const pid = await pidIn("child.pid");
    await expect.poll(() => alive(pid)).toBe(false);
  });

  it("kills a child that ignores the first signal", async () => {
    await (await shell()).exec(
      `bash -c 'trap "" TERM; echo $$ > stubborn.pid; while :; do sleep 0.1; done' & sleep 60`,
      { timeoutMs: 500 },
    );
    const pid = await pidIn("stubborn.pid");
    await expect.poll(() => alive(pid), { timeout: 5_000 }).toBe(false);
  });

  it("rejects when the caller aborts", async () => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 100);
    await expect(
      (await shell()).exec("sleep 60", { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it("gives commands the environment and directory Flue's shell gives them", async () => {
    process.env.SESSION_SHELL_SECRET = "hidden";
    try {
      const options = { cwd: dir, env: { EXTRA: "1", LANG: undefined } };
      const read = "env | grep -v '^_=\\|^SHLVL=' | sort; pwd";
      const flue = await local(options).createSandbox({ id: "test" });
      const ours = await sessionShell(options).createSandbox({ id: "test" });
      const expected = await flue.exec(read);
      expect(await ours.exec(read)).toEqual(expected);
      expect(expected.stdout).toContain("EXTRA=1");
      expect(expected.stdout).not.toContain("SESSION_SHELL_SECRET");
    } finally {
      delete process.env.SESSION_SHELL_SECRET;
    }
  });
});
