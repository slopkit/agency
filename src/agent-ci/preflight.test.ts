import { describe, expect, it } from "vitest";
import {
  buildAgentMessage,
  decidePreflight,
  humanLabelChangeAfter,
  isBotUser,
  lastSuccessfulAgentJob,
  type LabelEventWithUser,
  type PipelineJob,
} from "./preflight.ts";

const jobs = (
  rows: Array<Partial<PipelineJob> & Pick<PipelineJob, "id" | "status">>,
): PipelineJob[] =>
  rows.map((r) => ({
    name: "kit:agent:scaffolder",
    finished_at: r.finished_at ?? null,
    ...r,
  }));

describe("isBotUser", () => {
  it("detects GitLab bot flag and username patterns", () => {
    expect(isBotUser({ bot: true, username: "alice" })).toBe(true);
    expect(isBotUser({ username: "group_158_bot_abc" })).toBe(true);
    expect(isBotUser({ username: "kit-scaffolder" })).toBe(true);
    expect(isBotUser({ username: "wsosnowski" })).toBe(false);
    expect(isBotUser(null)).toBe(false);
  });
});

describe("lastSuccessfulAgentJob", () => {
  it("returns newest success excluding current job", () => {
    const list = jobs([
      { id: 1, status: "success", finished_at: "2026-01-01T10:00:00Z" },
      { id: 2, status: "success", finished_at: "2026-01-02T10:00:00Z" },
      { id: 3, status: "running", finished_at: null },
    ]);
    expect(lastSuccessfulAgentJob(list, "scaffolder", 3)?.id).toBe(2);
    expect(lastSuccessfulAgentJob(list, "scaffolder", 2)?.id).toBe(1);
  });
});

describe("humanLabelChangeAfter", () => {
  const events: LabelEventWithUser[] = [
    {
      action: "add",
      label: "status::draft",
      createdAt: "2026-01-01T09:00:00Z",
      user: { username: "alice" },
    },
    {
      action: "add",
      label: "status::ready",
      createdAt: "2026-01-02T12:00:00Z",
      user: { username: "group_1_bot_x", bot: true },
    },
    {
      action: "add",
      label: "status::draft",
      createdAt: "2026-01-03T08:00:00Z",
      user: { username: "alice" },
    },
  ];

  it("ignores bot label changes", () => {
    expect(humanLabelChangeAfter(events, "2026-01-02T11:00:00Z")?.createdAt)
      .toBe("2026-01-03T08:00:00Z");
    expect(humanLabelChangeAfter(events, "2026-01-03T09:00:00Z")).toBeNull();
  });
});

describe("decidePreflight", () => {
  const base = {
    role: "scaffolder",
    currentJobId: 99,
    mr: {
      title: "SPEC: demo",
      labels: ["kit::spec", "status::draft"],
      description: "A demo spec",
    },
    notes: [] as [],
    commits: [] as [],
    baseMessage: "Refine the kit::spec work on this MR.",
    labelEvents: [] as LabelEventWithUser[],
  };

  it("skips when prior success and no human label change", () => {
    const decision = decidePreflight({
      ...base,
      jobs: jobs([
        { id: 1, status: "success", finished_at: "2026-01-02T10:00:00Z" },
      ]),
      labelEvents: [
        {
          action: "add",
          label: "kit::spec",
          createdAt: "2026-01-01T00:00:00Z",
          user: { username: "alice" },
        },
        {
          action: "add",
          label: "status::draft",
          createdAt: "2026-01-02T11:00:00Z",
          user: { username: "group_1_bot_x", bot: true },
        },
      ],
    });
    expect(decision.skip).toBe(true);
    if (decision.skip) expect(decision.reason).toMatch(/already succeeded/);
  });

  it("runs on first success absence", () => {
    const decision = decidePreflight({
      ...base,
      jobs: jobs([{ id: 1, status: "failed", finished_at: "2026-01-02T10:00:00Z" }]),
    });
    expect(decision.skip).toBe(false);
    if (!decision.skip) {
      expect(decision.priorSuccessAt).toBeNull();
      expect(decision.message).toContain("First run");
      expect(decision.message).toContain("SPEC: demo");
    }
  });

  it("re-runs when human changes status after prior success", () => {
    const decision = decidePreflight({
      ...base,
      jobs: jobs([
        { id: 1, status: "success", finished_at: "2026-01-02T10:00:00Z" },
      ]),
      labelEvents: [
        {
          action: "add",
          label: "status::ready",
          createdAt: "2026-01-03T10:00:00Z",
          user: { username: "alice" },
        },
      ],
    });
    expect(decision.skip).toBe(false);
    if (!decision.skip) {
      expect(decision.priorSuccessAt).toBe("2026-01-02T10:00:00Z");
      expect(decision.message).toContain("Re-run");
      expect(decision.message).toContain("status::ready");
    }
  });

  it("re-runs when human comments after prior success", () => {
    const decision = decidePreflight({
      ...base,
      jobs: jobs([
        { id: 1, status: "success", finished_at: "2026-01-02T10:00:00Z" },
      ]),
      notes: [{
        id: 9,
        body: "please go deeper on auth",
        createdAt: "2026-01-03T12:00:00Z",
        author: "alice",
      }],
    });
    expect(decision.skip).toBe(false);
    if (!decision.skip) {
      expect(decision.message).toContain("please go deeper on auth");
    }
  });

  it("skips when a sibling job is already running", () => {
    const decision = decidePreflight({
      ...base,
      jobs: jobs([
        {
          id: 1,
          status: "running",
          finished_at: null,
          created_at: "2026-01-02T10:00:00Z",
        },
      ]),
    });
    expect(decision.skip).toBe(true);
    if (decision.skip) expect(decision.reason).toMatch(/already running/);
  });
});

describe("buildAgentMessage", () => {
  it("includes notes and commits", () => {
    const msg = buildAgentMessage({
      baseMessage: "Go.",
      role: "planner",
      mr: { title: "T", labels: ["kit::task"], description: "desc" },
      notes: [{
        id: 1,
        body: "please deepen the plan",
        createdAt: "2026-01-01T00:00:00Z",
        author: "alice",
      }],
      commits: [{
        shortId: "abc",
        title: "plan: draft",
        authoredDate: "2026-01-01T01:00:00Z",
        authorName: "alice",
      }],
      priorSuccessAt: null,
      priorJobId: null,
      labelEvents: [],
    });
    expect(msg).toContain("please deepen the plan");
    expect(msg).toContain("abc plan: draft");
  });
});
