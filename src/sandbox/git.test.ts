import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ensureRepo, type RunCommand } from "./git.ts";
import { rmSync } from "node:fs";

describe("ensureRepo", () => {
  let root: string;

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it("clones once when repo dir is missing", async () => {
    root = await mkdtemp(join(tmpdir(), "kit-git-"));
    const sandboxDir = join(root, "sandbox");
    await mkdir(sandboxDir, { recursive: true });

    const calls: Array<{ cmd: string; args: string[]; cwd?: string }> = [];
    const run: RunCommand = async (cmd, args, opts) => {
      calls.push({ cmd, args, cwd: opts?.cwd });
      return { code: 0, stdout: "", stderr: "" };
    };

    await ensureRepo(
      sandboxDir,
      {
        cloneUrl: "https://gitlab.example/g/p.git",
        branch: "feature/x",
        token: "tok",
      },
      run,
    );

    expect(calls).toHaveLength(1);
    expect(calls[0].cmd).toBe("git");
    expect(calls[0].args[0]).toBe("clone");
    expect(calls[0].args).toContain("--branch");
    expect(calls[0].args).toContain("feature/x");
    expect(calls[0].args.at(-1)).toBe(join(sandboxDir, "repo"));
    const urlArg = calls[0].args.find((a) => a.includes("gitlab.example"));
    expect(urlArg).toMatch(/oauth2:tok@/);
  });

  it("fetches and checks out when repo already exists", async () => {
    root = await mkdtemp(join(tmpdir(), "kit-git-"));
    const sandboxDir = join(root, "sandbox");
    const repoDir = join(sandboxDir, "repo");
    await mkdir(join(repoDir, ".git"), { recursive: true });
    await writeFile(join(repoDir, ".git", "HEAD"), "ref: refs/heads/main\n");

    const calls: Array<{ cmd: string; args: string[]; cwd?: string }> = [];
    const run: RunCommand = async (cmd, args, opts) => {
      calls.push({ cmd, args, cwd: opts?.cwd });
      return { code: 0, stdout: "", stderr: "" };
    };

    await ensureRepo(
      sandboxDir,
      {
        cloneUrl: "https://gitlab.example/g/p.git",
        branch: "feature/y",
        token: "tok",
      },
      run,
    );

    expect(calls.some((c) => c.args[0] === "clone")).toBe(false);
    expect(calls.some((c) => c.args[0] === "fetch" && c.cwd === repoDir)).toBe(
      true,
    );
    expect(
      calls.some(
        (c) =>
          c.args[0] === "checkout" &&
          c.args.includes("feature/y") &&
          c.cwd === repoDir,
      ),
    ).toBe(true);
  });

  it("throws when run returns non-zero", async () => {
    root = await mkdtemp(join(tmpdir(), "kit-git-"));
    const sandboxDir = join(root, "sandbox");
    await mkdir(sandboxDir, { recursive: true });

    const run: RunCommand = async () => ({
      code: 128,
      stdout: "",
      stderr: "boom",
    });

    await expect(
      ensureRepo(
        sandboxDir,
        {
          cloneUrl: "https://gitlab.example/g/p.git",
          branch: "main",
          token: "tok",
        },
        run,
      ),
    ).rejects.toThrow(/boom|128|git/i);
  });
});
