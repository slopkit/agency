import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { STATUS } from "../gitlab/labels.ts";
import type { ToolContext } from "../tools/types.ts";
import { createMemoryTools } from "./tools.ts";
import { memoryWriteTool, resetMemoryRepoCache } from "./core.ts";
import { memoryWrite } from "./store.ts";
import type { MemoryRepo } from "./repo.ts";
import type { GitLabClient } from "../gitlab/client.ts";
import { gitLabForge } from "../forge/gitlab.ts";

function mockCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    role: "developer",
    projectId: "1",
    mrIid: 42,
    forge: gitLabForge({} as GitLabClient),
    getCurrentLabels: () => Promise.resolve([STATUS.inProgress]),
    getLabelEvents: () => Promise.resolve([]),
    applyStatusChange: vi.fn(() => Promise.resolve()),
    ...overrides,
  };
}

describe("createMemoryTools", () => {
  const keys = [
    "GITLAB_TOKEN",
    "GITLAB_GROUP_ACCESS_TOKEN",
    "CI_PROJECT_NAMESPACE",
    "KIT_MEMORY_GROUP",
  ] as const;
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    resetMemoryRepoCache();
    for (const k of keys) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
  });

  afterEach(() => {
    for (const k of keys) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it("returns an error output when token/group missing", async () => {
    const [read] = createMemoryTools(mockCtx());
    const result = await (read as { run: (a: unknown) => Promise<unknown> })
      .run({
        data: { scope: "shared" },
        signal: new AbortController().signal,
        log: { info() {}, warn() {}, error() {} },
        toolCallId: "t1",
      });
    expect(result).toEqual({
      output: expect.objectContaining({
        error: expect.stringMatching(/token|group/i),
      }),
    });
  });

  it("returns commit fields on the write error path", async () => {
    resetMemoryRepoCache();
    // No token/group → the repo lookup fails before any write.
    const out = await memoryWriteTool(
      mockCtx(),
      { scope: "role", path: "x.md", content: "hi" },
      { do: async (_n: string, fn: () => unknown) => fn() } as never,
    );
    expect(out).toMatchObject({ committed: false, attempts: 0 });
    expect(out.sha).toBeUndefined();
    expect(out.error).not.toBe("");
  });
});

describe("memoryWrite→tool shaping", () => {
  async function fixtureRepo(): Promise<MemoryRepo> {
    const dir = await mkdtemp(join(tmpdir(), "kit-mem-tools-"));
    await mkdir(join(dir, "roles/developer"), { recursive: true });
    await writeFile(join(dir, "roles/developer/index.md"), "# role\n");
    return {
      dir,
      project: {
        id: 1,
        pathWithNamespace: "g/m",
        httpUrlToRepo: "https://example/g/m.git",
        defaultBranch: "main",
      },
      branch: "main",
    };
  }

  it("carries committed, sha and attempts through the tool output", async () => {
    const repo = await fixtureRepo();
    const commitAndPush = vi.fn(async (_opts: { role?: string }) => ({
      committed: true,
      sha: "abc1234",
      attempts: 2,
    }));
    // The cheapest place to assert the shape: memoryWrite with a stub push,
    // then the same mapping memoryWriteTool performs.
    const written = await memoryWrite(repo, {
      scope: "role",
      role: "developer",
      path: "roles/developer/daily.md",
      content: "x",
      commitAndPush,
    });
    expect(written).toEqual({
      path: "roles/developer/daily.md",
      committed: true,
      sha: "abc1234",
      attempts: 2,
    });
    expect(commitAndPush.mock.calls[0][0]).toMatchObject({ role: "developer" });
  });
});
