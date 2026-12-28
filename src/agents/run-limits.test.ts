import { describe, expect, it } from "vitest";
import type { ChangeNote } from "../forge/types.ts";
import * as developer from "./developer.ts";
import * as documenter from "./documenter.ts";
import * as guardian from "./guardian.ts";
import * as indexer from "./indexer.ts";
import * as janitor from "./janitor.ts";
import * as planner from "./planner.ts";
import * as reviewer from "./reviewer.ts";
import * as scaffolder from "./scaffolder.ts";
import * as steward from "./steward.ts";
import * as tester from "./tester.ts";
import { costStopMark, postCostStopNote, RUN_TIMEOUT_MS, type RunCostLimitHit } from "./run-limits.ts";

const HIT: RunCostLimitHit = { submissionId: "sub-1", conversationId: "c", spentUsd: 1.0234, limitUsd: 1 };

function fakeForge(existing: string[] = []) {
  const posted: { mrIid: number; body: string }[] = [];
  const notes: ChangeNote[] = existing.map((body, i) => ({ id: i + 1, body, system: false, createdAt: "" }));
  return {
    posted,
    noteContext: {
      role: "developer" as const,
      projectId: "42",
      mrIid: 7,
      forge: {
        listChangeNotes: async () => notes,
        addChangeNote: async (mrIid: number, body: string) => {
          posted.push({ mrIid, body });
          notes.push({ id: notes.length + 1, body, system: false, createdAt: "" });
          return { id: notes.length };
        },
      },
    },
  };
}

const quiet = () => {};

describe("run limits", () => {
  it("gives every role agent three hours and a cost-limit note hook", () => {
    expect(RUN_TIMEOUT_MS).toBe(10_800_000);
    const modules = [scaffolder, planner, developer, reviewer, tester, documenter, guardian, janitor, steward, indexer];
    for (const mod of modules) {
      const agent = Object.entries(mod).find(([name, value]) => /^[A-Z]/.test(name) && typeof value === "function")?.[1];
      expect((agent as { durability?: unknown }).durability).toEqual({ timeoutMs: 10_800_000 });
      expect(typeof (mod as { onRunCostLimit?: unknown }).onRunCostLimit).toBe("function");
    }
  });

  it("posts one note on the run's MR, read from the session context", async () => {
    const forge = fakeForge();
    const outcome = await postCostStopNote("developer", HIT, {
      context: { projectId: 42, mrIid: 7 },
      env: {},
      noteContext: forge.noteContext,
      log: quiet,
    });
    expect(outcome).toBe("posted");
    expect(forge.posted).toHaveLength(1);
    expect(forge.posted[0]!.mrIid).toBe(7);
    expect(forge.posted[0]!.body).toContain("$1.00 cost limit ($1.02 spent)");
    expect(forge.posted[0]!.body).toContain(costStopMark("sub-1"));
    expect(forge.posted[0]!.body.startsWith("Dispatch to")).toBe(false);

    const again = await postCostStopNote("developer", HIT, {
      context: { projectId: 42, mrIid: 7 },
      env: {},
      noteContext: forge.noteContext,
      log: quiet,
    });
    expect(again).toBe("already-present");
    expect(forge.posted).toHaveLength(1);
  });

  it("posts again for a different run on the same MR", async () => {
    const forge = fakeForge([`old\n${costStopMark("sub-0")}`]);
    const outcome = await postCostStopNote("developer", HIT, {
      context: { mrIid: 7 }, env: {}, noteContext: forge.noteContext, log: quiet,
    });
    expect(outcome).toBe("posted");
  });

  it("skips wakes that owe no MR a reply, and runs with no MR", async () => {
    const forge = fakeForge();
    const opts = { env: {}, noteContext: forge.noteContext, log: quiet };
    expect(await postCostStopNote("steward", HIT, { ...opts, context: { mrIid: 7 } })).toBe("skipped");
    expect(await postCostStopNote("scaffolder", HIT, { ...opts, context: { mrIid: 7, mode: "split" } })).toBe("skipped");
    expect(await postCostStopNote("developer", HIT, { ...opts, context: { mrIid: 7, wakeExpectsReply: false } })).toBe("skipped");
    expect(await postCostStopNote("developer", HIT, { ...opts, context: {} })).toBe("skipped");
    expect(forge.posted).toEqual([]);
  });

  it("never throws, and redacts the token from a failure line", async () => {
    const lines: string[] = [];
    const outcome = await postCostStopNote("developer", HIT, {
      context: { mrIid: 7 },
      env: { GITLAB_TOKEN: "glpat-secret-value-123" },
      noteContext: {
        role: "developer", projectId: "42", mrIid: 7,
        forge: {
          listChangeNotes: async () => { throw new Error("401 for glpat-secret-value-123"); },
          addChangeNote: async () => ({ id: 1 }),
        },
      },
      log: (line) => lines.push(line),
      retryMs: 1,
    });
    expect(outcome).toBe("failed");
    expect(lines.join("\n")).not.toContain("glpat-secret-value-123");
  });

  it("gives up after the timeout", async () => {
    const outcome = await postCostStopNote("developer", HIT, {
      context: { mrIid: 7 }, env: {}, log: quiet, timeoutMs: 20, retryMs: 1,
      noteContext: {
        role: "developer", projectId: "42", mrIid: 7,
        forge: { listChangeNotes: () => new Promise(() => {}), addChangeNote: async () => ({ id: 1 }) },
      },
    });
    expect(outcome).toBe("failed");
  });

  it("retries a failed try, and never retries a write that timed out", async () => {
    let reads = 0;
    const posted: string[] = [];
    const flaky = {
      role: "developer" as const, projectId: "42", mrIid: 7,
      forge: {
        listChangeNotes: async () => {
          reads += 1;
          if (reads === 1) throw new Error("503");
          return [];
        },
        addChangeNote: async (_mrIid: number, body: string) => { posted.push(body); return { id: 1 }; },
      },
    };
    expect(await postCostStopNote("developer", HIT, {
      context: { mrIid: 7 }, env: {}, noteContext: flaky, log: quiet, retryMs: 1,
    })).toBe("posted");
    expect(posted).toHaveLength(1);

    let writes = 0;
    const slowWrite = {
      role: "developer" as const, projectId: "42", mrIid: 7,
      forge: {
        listChangeNotes: async () => [],
        addChangeNote: () => { writes += 1; return new Promise<{ id: number }>(() => {}); },
      },
    };
    expect(await postCostStopNote("developer", HIT, {
      context: { mrIid: 7 }, env: {}, noteContext: slowWrite, log: quiet, timeoutMs: 20, retryMs: 1,
    })).toBe("failed");
    expect(writes).toBe(1);
  });
});
