import type { ToolStep } from "@flue/runtime";
import { describe, expect, it, vi } from "vitest";
import { START_NOTE_MARKER, isStartNote } from "../gitlab/start-note.ts";
import { createAnnounceTool } from "./announce.ts";
import { createStartNoteLatch } from "./core/announce.ts";
import { ToolNotAllowedError, type ToolContext } from "./types.ts";
import type { GitLabClient } from "../gitlab/client.ts";
import { gitLabForge } from "../forge/gitlab.ts";

function mockGitlab() {
  return {
    createMrNote: vi.fn(async () => ({ id: 99 })),
  } as unknown as GitLabClient;
}

function makeCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    role: "developer",
    projectId: "1",
    mrIid: 3,
    forge: gitLabForge(mockGitlab()),
    getCurrentLabels: async () => [],
    getLabelEvents: async () => [],
    applyStatusChange: async () => undefined,
    ...overrides,
  };
}

const stepStub: ToolStep = {
  async do(_name, fn) {
    return await fn();
  },
};

const runOpts = {
  signal: new AbortController().signal,
  log: { info() {}, warn() {}, error() {} },
  toolCallId: "t1",
  step: stepStub,
};

type Output = {
  posted: boolean;
  reason: string;
  noteId: number;
  mrIid: number;
};

async function post(
  ctx: ToolContext,
  latch: ReturnType<typeof createStartNoteLatch>,
  body = "Rework the preflight anchor so a start note cannot swallow a wake.",
): Promise<Output> {
  const tool = createAnnounceTool(ctx, latch);
  const result = await tool.run({ data: { body }, ...runOpts }) as {
    output: Output;
  };
  return result.output;
}

describe("mr_announce", () => {
  it("posts one sentence with the invisible mark and the session footer", async () => {
    const gitlab = mockGitlab();
    const out = await post(makeCtx({ forge: gitLabForge(gitlab) }), createStartNoteLatch(false, () => {}));
    expect(out).toEqual({ posted: true, reason: "", noteId: 99, mrIid: 3 });
    const body = vi.mocked(gitlab.createMrNote).mock.calls[0]?.[1] ?? "";
    expect(body.startsWith(
      "Rework the preflight anchor so a start note cannot swallow a wake.",
    )).toBe(true);
    expect(body).toContain(START_NOTE_MARKER);
    expect(body).toContain("[Runtime session]");
    expect(isStartNote(body)).toBe(true);
  });

  it("answers a second call in the same turn and posts nothing", async () => {
    const gitlab = mockGitlab();
    const latch = createStartNoteLatch(false, () => {});
    const ctx = makeCtx({ forge: gitLabForge(gitlab) });
    expect((await post(ctx, latch)).posted).toBe(true);
    const second = await post(ctx, latch, "A second sentence that must not post.");
    expect(second).toEqual({
      posted: false,
      reason: "already_announced",
      noteId: 0,
      mrIid: 3,
    });
    expect(vi.mocked(gitlab.createMrNote)).toHaveBeenCalledTimes(1);
  });

  it("announces again on the next wake of the same session", async () => {
    const gitlab = mockGitlab();
    const ctx = makeCtx({ forge: gitLabForge(gitlab) });
    // One persisted flag, as `usePersistentState` keeps it across turns.
    let posted = false;
    const markPosted = () => {
      posted = true;
    };
    expect((await post(ctx, createStartNoteLatch(posted, markPosted))).posted)
      .toBe(true);
    // `useAgentStart` clears the flag for the next delivered message.
    posted = false;
    expect((await post(ctx, createStartNoteLatch(posted, markPosted))).posted)
      .toBe(true);
    expect(vi.mocked(gitlab.createMrNote)).toHaveBeenCalledTimes(2);
  });

  it("stays taken when the same turn renders again after the post", async () => {
    let posted = false;
    const markPosted = () => {
      posted = true;
    };
    createStartNoteLatch(posted, markPosted).claim();
    // The next render reads the persisted flag, not the old render's copy.
    expect(createStartNoteLatch(posted, markPosted).taken()).toBe(true);
  });

  it("posts nothing and does not fail without a merge request", async () => {
    const gitlab = mockGitlab();
    const out = await post(
      makeCtx({ forge: gitLabForge(gitlab), mrIid: 0 }),
      createStartNoteLatch(false, () => {}),
    );
    expect(out).toEqual({
      posted: false,
      reason: "no_merge_request",
      noteId: 0,
      mrIid: 0,
    });
    expect(vi.mocked(gitlab.createMrNote)).not.toHaveBeenCalled();
  });

  it("refuses a role whose lane has no announce tool", async () => {
    await expect(
      post(makeCtx({ role: "steward" }), createStartNoteLatch(false, () => {})),
    ).rejects.toBeInstanceOf(ToolNotAllowedError);
  });

  it("refuses an empty sentence", async () => {
    const gitlab = mockGitlab();
    await expect(
      post(makeCtx({ forge: gitLabForge(gitlab) }), createStartNoteLatch(false, () => {}), "   "),
    ).rejects.toThrow(/one sentence/);
    expect(vi.mocked(gitlab.createMrNote)).not.toHaveBeenCalled();
  });
});
