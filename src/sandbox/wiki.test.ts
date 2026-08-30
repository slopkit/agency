import { describe, expect, it, vi } from "vitest";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { refreshWikiView } from "./wiki.ts";
import type { RunGit } from "../memory/repo.ts";

describe("refreshWikiView", () => {
  it("clones memory wiki into sandbox wiki/ via checkoutDir", async () => {
    const root = await mkdtemp(join(tmpdir(), "kit-wiki-"));
    const sandboxDir = join(root, "sbx");
    const calls: string[][] = [];
    const runGit: RunGit = async (args) => {
      calls.push(args);
      return { code: 0, stdout: "", stderr: "" };
    };
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("/projects/") && (!init || !init.method || init.method === "GET")) {
        return new Response(
          JSON.stringify({
            id: 11,
            path_with_namespace: "dev-agency/kit-memory",
            http_url_to_repo:
              "https://gitlab.example/dev-agency/kit-memory.git",
            default_branch: "main",
          }),
          { status: 200 },
        );
      }
      return new Response("bad", { status: 500 });
    });

    const result = await refreshWikiView({
      sandboxDir,
      role: "developer",
      token: "tok",
      apiUrl: "https://gitlab.example/api/v4",
      groupPath: "dev-agency",
      fetchFn: fetchFn as typeof fetch,
      runGit,
    });

    expect(result.dir).toBe(join(sandboxDir, "wiki"));
    expect(calls.some((a) => a[0] === "clone")).toBe(true);
    const clone = calls.find((a) => a[0] === "clone");
    expect(clone?.[clone.length - 1]).toBe("wiki");
  });
});
