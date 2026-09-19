import { describe, expect, it, vi } from "vitest";
import {
  commitAndPush,
  ensureMemoryRepo,
  stubFilesForRole,
  type MemoryRepo,
  type RunGit,
} from "./repo.ts";
import type { MemoryGitlabConfig } from "./gitlab-api.ts";

const cfg: MemoryGitlabConfig = {
  apiUrl: "https://gitlab.example/api/v4",
  token: "tok",
  groupPath: "dev-agency",
  projectPath: "kit-memory",
};

describe("stubFilesForRole", () => {
  it("seeds shared index and role index/timeline", () => {
    const stubs = stubFilesForRole("developer");
    expect(stubs.map((s) => s.path)).toEqual([
      "shared/index.md",
      "roles/developer/index.md",
      "roles/developer/timeline.md",
    ]);
  });
});

describe("ensureMemoryRepo", () => {
  it("clones when checkout is missing", async () => {
    const calls: string[][] = [];
    const runGit: RunGit = async (args) => {
      calls.push(args);
      return { code: 0, stdout: "", stderr: "" };
    };
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("/projects/") && (!init || !init.method || init.method === "GET")) {
        return new Response("{}", { status: 404 });
      }
      if (u.includes("/namespaces")) {
        return new Response(
          JSON.stringify([
            { id: 3, path: "dev-agency", full_path: "dev-agency" },
          ]),
          { status: 200 },
        );
      }
      if (u.endsWith("/projects") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            id: 11,
            path_with_namespace: "dev-agency/kit-memory",
            http_url_to_repo:
              "https://gitlab.example/dev-agency/kit-memory.git",
            default_branch: "main",
          }),
          { status: 201 },
        );
      }
      return new Response("bad", { status: 500 });
    });

    const { mkdtemp } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const root = await mkdtemp(join(tmpdir(), "kit-mem-repo-"));

    const repo = await ensureMemoryRepo({
      cfg,
      role: "developer",
      projectRoot: root,
      fetchFn: fetchFn as typeof fetch,
      runGit,
    });

    expect(repo.project.id).toBe(11);
    expect(calls.some((a) => a[0] === "clone")).toBe(true);
  });

  it("clones when .kit-memory exists but is not a git checkout", async () => {
    const { mkdtemp, mkdir, readdir, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const root = await mkdtemp(join(tmpdir(), "kit-mem-stale-"));
    const dest = join(root, ".kit-memory");
    await mkdir(dest);
    await writeFile(join(dest, "stale.txt"), "leftover\n");

    const calls: string[][] = [];
    const runGit: RunGit = async (args, cwd) => {
      calls.push(args);
      if (args[0] === "clone") {
        const name = args[args.length - 1];
        const cloneDest = join(cwd, name);
        try {
          const files = await readdir(cloneDest);
          if (files.length > 0) {
            return {
              code: 1,
              stdout: "",
              stderr:
                `fatal: destination path '${name}' already exists and is not an empty directory.\n`,
            };
          }
        } catch {
          // dest missing — clone would create it
        }
        await mkdir(join(cloneDest, ".git"), { recursive: true });
        return { code: 0, stdout: "", stderr: "" };
      }
      return { code: 0, stdout: "", stderr: "" };
    };
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("/projects/") && (!init || !init.method || init.method === "GET")) {
        return new Response("{}", { status: 404 });
      }
      if (u.includes("/namespaces")) {
        return new Response(
          JSON.stringify([
            { id: 3, path: "dev-agency", full_path: "dev-agency" },
          ]),
          { status: 200 },
        );
      }
      if (u.endsWith("/projects") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            id: 11,
            path_with_namespace: "dev-agency/kit-memory",
            http_url_to_repo:
              "https://gitlab.example/dev-agency/kit-memory.git",
            default_branch: "main",
          }),
          { status: 201 },
        );
      }
      return new Response("bad", { status: 500 });
    });

    const repo = await ensureMemoryRepo({
      cfg,
      role: "developer",
      projectRoot: root,
      fetchFn: fetchFn as typeof fetch,
      runGit,
    });

    expect(repo.project.id).toBe(11);
    expect(calls.some((a) => a[0] === "clone")).toBe(true);
  });

  it("does not rmdir .git when two ensures race a leftover checkout", async () => {
    const { mkdtemp, mkdir, writeFile, access } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const root = await mkdtemp(join(tmpdir(), "kit-mem-race-"));
    const dest = join(root, ".kit-memory");
    await mkdir(dest);
    await writeFile(join(dest, "stale.txt"), "leftover\n");

    let clones = 0;
    let enteredClone = false;
    let releaseWrite: () => void = () => {};
    const writeGate = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });

    const runGit: RunGit = async (args, cwd) => {
      if (args[0] === "clone") {
        clones += 1;
        const name = args[args.length - 1] ?? ".kit-memory";
        const cloneDest = join(cwd, name);
        enteredClone = true;
        await writeGate;
        await mkdir(join(cloneDest, ".git", "objects"), { recursive: true });
        await writeFile(join(cloneDest, ".git", "HEAD"), "ref: refs/heads/main\n");
        for (let i = 0; i < 40; i++) {
          await writeFile(join(cloneDest, ".git", "objects", `blob-${i}`), "x\n");
        }
        return { code: 0, stdout: "", stderr: "" };
      }
      return { code: 0, stdout: "", stderr: "" };
    };
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("/projects/") && (!init || !init.method || init.method === "GET")) {
        return new Response("{}", { status: 404 });
      }
      if (u.includes("/namespaces")) {
        return new Response(
          JSON.stringify([
            { id: 3, path: "dev-agency", full_path: "dev-agency" },
          ]),
          { status: 200 },
        );
      }
      if (u.endsWith("/projects") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            id: 11,
            path_with_namespace: "dev-agency/kit-memory",
            http_url_to_repo:
              "https://gitlab.example/dev-agency/kit-memory.git",
            default_branch: "main",
          }),
          { status: 201 },
        );
      }
      return new Response("bad", { status: 500 });
    });

    const opts = {
      cfg,
      role: "planner" as const,
      projectRoot: root,
      fetchFn: fetchFn as typeof fetch,
      runGit,
    };
    const first = ensureMemoryRepo(opts);
    while (!enteredClone) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const second = ensureMemoryRepo(opts);
    await new Promise((resolve) => setTimeout(resolve, 20));
    releaseWrite();

    await expect(Promise.all([first, second])).resolves.toBeDefined();
    await access(join(dest, ".git", "HEAD"));
    expect(clones).toBe(1);
  });
});

describe("commitAndPush", () => {
  it("retries push once after rebase", async () => {
    let pushes = 0;
    const runGit: RunGit = async (args) => {
      if (args[0] === "status") {
        return { code: 0, stdout: "M shared/index.md\n", stderr: "" };
      }
      if (args[0] === "add" || args.includes("commit")) {
        return { code: 0, stdout: "", stderr: "" };
      }
      if (args[0] === "push") {
        pushes += 1;
        if (pushes === 1) {
          return { code: 1, stdout: "", stderr: "rejected" };
        }
        return { code: 0, stdout: "", stderr: "" };
      }
      if (args[0] === "pull") {
        return { code: 0, stdout: "", stderr: "" };
      }
      return { code: 0, stdout: "", stderr: "" };
    };

    const repo: MemoryRepo = {
      dir: "/tmp/fake",
      project: {
        id: 1,
        pathWithNamespace: "g/m",
        httpUrlToRepo: "https://example/g/m.git",
        defaultBranch: "main",
      },
      branch: "main",
    };

    await commitAndPush({
      repo,
      message: "memory: update",
      token: "t",
      runGit,
    });
    expect(pushes).toBe(2);
  });
});
