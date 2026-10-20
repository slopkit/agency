import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { STATUS } from "../gitlab/labels.ts";
import type { ToolContext } from "../tools/types.ts";
import { createMemoryTools } from "./tools.ts";
import { resetMemoryRepoCache } from "./core.ts";

function mockCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    role: "developer",
    projectId: "1",
    mrIid: 42,
    gitlab: {} as ToolContext["gitlab"],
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
});
