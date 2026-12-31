import { describe, expect, it, vi } from "vitest";
import type { ChangeEvent } from "../../src/forge/events.ts";
import {
  decideBlockedHandoff,
  parseBlockedBy,
} from "../../src/gitlab/blocked-by.ts";
import type {
  AgentWork,
  DependencyCandidate,
  ReadMrFn,
} from "../../src/relay/types.ts";
import type { ForgeConnection } from "../../src/tenants/types.ts";
import type { DispatchDeps } from "../dispatch.ts";
import { dispatchAgentEvent } from "./dispatcher.ts";
import {
  wakeDependentTasks,
  type DependencyWakeReaders,
} from "./dependent-wake.ts";
import type { AgentDispatchInput } from "./types.ts";

const GITLAB_CONNECTION: ForgeConnection = {
  id: "env",
  tenantId: "env",
  forge: "gitlab",
  apiUrl: "https://gitlab.example/api/v4",
  webUrl: "https://gitlab.example",
  identityMode: "single",
  shared: { username: "agency[bot]", tokenRef: "env://GITLAB_TOKEN" },
};

function runtimeDeps(): DispatchDeps {
  return { client: {} as DispatchDeps["client"] };
}

function taskPlan(blockers?: string): string {
  return `---\ntitle: A waiting task\nstatus: "status::draft"\nkind: task\nparent: an-epic\nspec: a-spec\nmr_iid: 470\n${
    blockers ? `blocked_by: ${blockers}\n` : ""
  }---\n\n# A waiting task\n`;
}

function candidate(
  iid: number,
  overrides: Partial<DependencyCandidate> = {},
): DependencyCandidate {
  return {
    iid,
    id: 9000 + iid,
    title: `Waiting task ${iid}`,
    url: `https://gitlab.example/group/project/-/merge_requests/${iid}`,
    labels: ["kit::task", "status::draft"],
    headSha: `sha-${iid}`,
    sourceBranch: `plan/task-${iid}`,
    ...overrides,
  };
}

function mergeEvent(
  change: Partial<ChangeEvent["change"]> = {},
): ChangeEvent {
  return {
    kind: "change",
    hostKind: "merge_request",
    repo: { id: "42", path: "group/project", defaultBranch: "main" },
    actor: { username: "alice" },
    action: "merge",
    change: {
      number: 12,
      id: 7712,
      title: "Fix the thing",
      state: "merged",
      labels: ["kit::task", "status::ready-for-review"],
      url: "https://gitlab.example/group/project/-/merge_requests/12",
      mergedAt: "2026-12-30T09:00:00Z",
      ...change,
    },
    labelDelta: { added: [], removed: [] },
  };
}

function closeEvent(
  change: Partial<ChangeEvent["change"]> = {},
): ChangeEvent {
  return {
    kind: "change",
    hostKind: "merge_request",
    repo: { id: "42", path: "group/project", defaultBranch: "main" },
    actor: { username: "alice" },
    action: "close",
    change: {
      number: 12,
      id: 7712,
      title: "Fix the thing",
      state: "closed",
      labels: ["kit::task", "status::ready"],
      url: "https://gitlab.example/group/project/-/merge_requests/12",
      ...change,
    },
    labelDelta: { added: [], removed: [] },
  };
}

function makeInput(overrides: Partial<AgentDispatchInput> = {}) {
  const dispatched: AgentWork[] = [];
  const dispatch = overrides.dispatch ??
    vi.fn(async (work: AgentWork) => {
      dispatched.push(work);
    });
  const input: AgentDispatchInput = {
    projectId: "42",
    projectPath: "group/project",
    apiToken: "token",
    dispatchDeps: runtimeDeps(),
    connection: GITLAB_CONNECTION,
    gitlabUrl: "https://gitlab.example",
    defaultBranch: "main",
    readMr: vi.fn(async () => ({
      id: 1,
      labels: [],
      state: "open",
    })),
    readMrPipelines: vi.fn(async () => []),
    dispatch,
    fetchPrevNote: vi.fn(async () => null),
    isOperatorActor: vi.fn(async () => false),
    writeMrLabels: vi.fn(async () => {}),
    markColdStart: vi.fn(async () => {}),
    ciCapNotified: new Set<string>(),
    ...overrides,
  };
  return { input, dispatched, dispatch };
}

function readers(opts: {
  candidates: DependencyCandidate[];
  files?: (mrIid: number) => string[];
  plan?: (path: string, ref: string) => string | null;
  readMr?: ReadMrFn;
}): DependencyWakeReaders & {
  listDraftTasks: ReturnType<typeof vi.fn>;
  listChangeFiles: ReturnType<typeof vi.fn>;
  readFileAtRef: ReturnType<typeof vi.fn>;
} {
  const listDraftTasks = vi.fn(async () => opts.candidates);
  const listChangeFiles = vi.fn(
    async ({ mrIid }: { mrIid: number }) =>
      opts.files ? opts.files(mrIid) : [
        `.slopkit/plans/tasks/task-${mrIid}/plan.md`,
      ],
  );
  const readFileAtRef = vi.fn(
    async ({ path, ref }: { path: string; ref: string }) =>
      opts.plan ? opts.plan(path, ref) : taskPlan("12"),
  );
  return {
    listDraftTasks,
    listChangeFiles,
    readFileAtRef,
    ...(opts.readMr ? { readMr: opts.readMr } : {}),
  } as DependencyWakeReaders & {
    listDraftTasks: ReturnType<typeof vi.fn>;
    listChangeFiles: ReturnType<typeof vi.fn>;
    readFileAtRef: ReturnType<typeof vi.fn>;
  };
}

describe("close handler — dependency wake on a close without merging", () => {
  it("wakes the waiting task's planner while another blocker stays open", async () => {
    const order: string[] = [];
    const dispatch = vi.fn(async (work: AgentWork) => {
      order.push(`${work.role}:${work.mrIid}:${work.reason}`);
    });
    const readMr = vi.fn(async () => ({
      id: 99,
      labels: [],
      state: "open",
    }));
    const scan = readers({
      candidates: [candidate(21)],
      plan: () => taskPlan("12,99"),
      readMr,
    });
    const { input } = makeInput({
      dispatch,
      readMr,
      listDraftTasks: scan.listDraftTasks,
      listChangeFiles: scan.listChangeFiles,
      readFileAtRef: scan.readFileAtRef,
      subscriptionLine: "Subscribed by @maintainer on !12.",
    });
    const result = await dispatchAgentEvent(closeEvent(), input);
    expect(result).toEqual({ dispatched: 2 });
    expect(order).toEqual(["wipe:12:mr_closed", "planner:21:dependency_closed"]);
    // A close gate does not need another blocker's state, so it reads none.
    expect(readMr).not.toHaveBeenCalled();

    const wake = dispatch.mock.calls[1][0];
    expect(wake).toMatchObject({
      projectId: "42",
      projectPath: "group/project",
      mrIid: 21,
      mrId: 9021,
      role: "planner",
      mode: "agent",
      reason: "dependency_closed",
      dependencyWake: { kind: "closed", blockerIid: 12 },
    });
    expect(wake.message).toContain("!12");
    expect(wake.message).toContain("Fix the thing");
    expect(wake.message).toContain("closed without merging");
    expect(wake.message).toContain("order may need re-evaluating");
    expect(wake.message).not.toContain("unblocked");
    expect(wake.message).not.toContain("Subscribed by");
    expect(wake.mrNotOpenAtWake).toBeUndefined();
    expect("mrNotOpenAtWake" in wake).toBe(false);
  });

  it("wakes even when another listed blocker is closed or unreadable", async () => {
    for (const state of ["closed", "unreadable"] as const) {
      const readMr = vi.fn(async () => {
        if (state === "unreadable") throw new Error("503 from GitLab");
        return { id: 99, labels: [], state: "closed" };
      });
      const scan = readers({
        candidates: [candidate(21)],
        plan: () => taskPlan("12,99"),
        readMr,
      });
      const { input, dispatched } = makeInput({
        readMr,
        listDraftTasks: scan.listDraftTasks,
        listChangeFiles: scan.listChangeFiles,
        readFileAtRef: scan.readFileAtRef,
      });
      const result = await dispatchAgentEvent(closeEvent(), input);
      expect(result).toEqual({ dispatched: 2 });
      expect(dispatched.map((work) => work.role)).toEqual(["wipe", "planner"]);
      expect(readMr).not.toHaveBeenCalled();
    }
  });

  it("wakes both waiting planners within the scan ceiling", async () => {
    const scan = readers({
      candidates: [candidate(21), candidate(22)],
      plan: () => taskPlan("12"),
    });
    const { input, dispatched } = makeInput({
      listDraftTasks: scan.listDraftTasks,
      listChangeFiles: scan.listChangeFiles,
      readFileAtRef: scan.readFileAtRef,
    });
    const result = await dispatchAgentEvent(closeEvent(), input);
    expect(result).toEqual({ dispatched: 3 });
    expect(
      dispatched.filter((work) => work.role === "planner").map((work) =>
        work.mrIid
      ),
    ).toEqual([21, 22]);
  });

  it("wakes nobody for an unrelated close, a blocker-less task or a ready task", async () => {
    const scan = readers({
      candidates: [
        candidate(21),
        candidate(22, { labels: ["kit::task", "status::ready"] }),
        candidate(23),
      ],
      plan: (path) => {
        if (path.includes("task-21")) return taskPlan("99");
        if (path.includes("task-23")) return taskPlan();
        return taskPlan("12");
      },
    });
    const { input, dispatched } = makeInput({
      listDraftTasks: scan.listDraftTasks,
      listChangeFiles: scan.listChangeFiles,
      readFileAtRef: scan.readFileAtRef,
    });
    const result = await dispatchAgentEvent(closeEvent(), input);
    expect(result).toEqual({ dispatched: 1 });
    expect(dispatched.map((work) => work.role)).toEqual(["wipe"]);
  });

  it("keeps the wipe, entry line and count of one when no task lists the closer", async () => {
    const lines: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((...args) => {
      lines.push(args.map(String).join(" "));
    });
    try {
      const scan = readers({ candidates: [] });
      const { input, dispatched } = makeInput({
        listDraftTasks: scan.listDraftTasks,
        listChangeFiles: scan.listChangeFiles,
        readFileAtRef: scan.readFileAtRef,
      });
      const result = await dispatchAgentEvent(closeEvent(), input);
      expect(result).toEqual({ dispatched: 1 });
      expect(dispatched).toHaveLength(1);
      expect(dispatched[0]?.role).toBe("wipe");
      expect(
        lines.filter((line) =>
          line ===
            "relay: mr project=42 mr=!12 action=close labels=kit::task,status::ready"
        ),
      ).toHaveLength(1);
    } finally {
      log.mockRestore();
    }
  });

  it("performs no scan when the readers are not wired", async () => {
    const { input, dispatched } = makeInput();
    const result = await dispatchAgentEvent(closeEvent(), input);
    expect(result).toEqual({ dispatched: 1 });
    expect(dispatched.map((work) => work.role)).toEqual(["wipe"]);
  });

  it("does not treat a close event that reports a merge as a close without merging", async () => {
    for (const change of [
      { state: "merged" as const },
      { state: "closed" as const, mergedAt: "2026-12-30T09:00:00Z" },
    ]) {
      const scan = readers({
        candidates: [candidate(21)],
        plan: () => taskPlan("12"),
      });
      const { input, dispatched } = makeInput({
        listDraftTasks: scan.listDraftTasks,
        listChangeFiles: scan.listChangeFiles,
        readFileAtRef: scan.readFileAtRef,
      });
      const result = await dispatchAgentEvent(closeEvent(change), input);
      expect(result).toEqual({ dispatched: 1 });
      expect(dispatched.map((work) => work.role)).toEqual(["wipe"]);
      expect(scan.listDraftTasks).not.toHaveBeenCalled();
      expect(scan.readFileAtRef).not.toHaveBeenCalled();
    }
  });

  it("logs a failed listing and still completes the close", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const listDraftTasks = vi.fn(async () => {
        throw new Error("list failed: 502 from GitLab");
      });
      const { input, dispatched } = makeInput({
        apiToken: "glpat-secret-token",
        listDraftTasks,
        listChangeFiles: vi.fn(async () => []),
        readFileAtRef: vi.fn(async () => null),
      });
      const result = await dispatchAgentEvent(closeEvent(), input);
      expect(result).toEqual({ dispatched: 1 });
      expect(dispatched.map((work) => work.role)).toEqual(["wipe"]);
      const logged = error.mock.calls.map((call) => call.join(" ")).join("\n");
      expect(logged).toContain("dependency scan failed");
      expect(logged).toContain("mr=!12");
      expect(logged).toContain("list failed");
      expect(logged).not.toContain("glpat-secret-token");
    } finally {
      error.mockRestore();
    }
  });

  it("skips a candidate whose changed-file or plan read fails and still wakes another", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const scan = readers({
        candidates: [candidate(21), candidate(22), candidate(23)],
        files: (mrIid) => {
          if (mrIid === 21) throw new Error("diffs 502");
          return [`.slopkit/plans/tasks/task-${mrIid}/plan.md`];
        },
        plan: (path) => {
          if (path.includes("task-22")) throw new Error("file 502");
          return taskPlan("12");
        },
      });
      const { input, dispatched } = makeInput({
        listDraftTasks: scan.listDraftTasks,
        listChangeFiles: scan.listChangeFiles,
        readFileAtRef: scan.readFileAtRef,
      });
      const result = await dispatchAgentEvent(closeEvent(), input);
      expect(result).toEqual({ dispatched: 2 });
      expect(dispatched.map((work) => work.role)).toEqual(["wipe", "planner"]);
      expect(dispatched[1]?.mrIid).toBe(23);
      const skipped = log.mock.calls.map((call) => call.join(" ")).join("\n");
      expect(skipped).toContain("candidate=!21");
      expect(skipped).toContain("changed files unreadable");
      expect(skipped).toContain("candidate=!22");
      expect(skipped).toContain("plan unreadable");
    } finally {
      error.mockRestore();
      log.mockRestore();
    }
  });

  it("skips unusable plans and logs no token or plan body", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const body = "PLAN-BODY-MARKER";
      const scan = readers({
        candidates: [
          candidate(21),
          candidate(22),
          candidate(23),
          candidate(24),
          candidate(25),
        ],
        files: (mrIid) => {
          if (mrIid === 21) return ["README.md"];
          if (mrIid === 22) {
            return [
              ".slopkit/plans/tasks/one/plan.md",
              ".slopkit/plans/tasks/two/plan.md",
            ];
          }
          if (mrIid === 23) {
            return [".slopkit/plans/tasks/../../etc/plan.md"];
          }
          return [`.slopkit/plans/tasks/task-${mrIid}/plan.md`];
        },
        plan: (path) => {
          if (path.includes("task-24")) return null;
          return `${taskPlan("0")}${body}`;
        },
      });
      const readMr = vi.fn(async () => ({
        id: 99,
        labels: [],
        state: "open",
      }));
      const { input, dispatched } = makeInput({
        readMr,
        listDraftTasks: scan.listDraftTasks,
        listChangeFiles: scan.listChangeFiles,
        readFileAtRef: scan.readFileAtRef,
      });
      const result = await dispatchAgentEvent(closeEvent(), input);
      expect(result).toEqual({ dispatched: 1 });
      expect(dispatched.map((work) => work.role)).toEqual(["wipe"]);
      // The invalid task-plan path is refused and the plan is never read.
      expect(scan.readFileAtRef).not.toHaveBeenCalledWith(
        expect.objectContaining({
          path: ".slopkit/plans/tasks/../../etc/plan.md",
        }),
      );
      expect(readMr).not.toHaveBeenCalled();
      const lines = log.mock.calls.map((call) => call.join(" ")).join("\n");
      expect(lines).toContain("candidate=!21 reason=no task plan file");
      expect(lines).toContain("candidate=!22 reason=2 task plan files");
      expect(lines).toContain("candidate=!23 reason=no task plan file");
      expect(lines).toContain("candidate=!24 reason=task plan missing at head");
      expect(lines).toContain("candidate=!25 reason=blocked_by unparseable");
      expect(lines).not.toContain("PLAN-BODY-MARKER");
      expect(lines).not.toContain("token");
    } finally {
      log.mockRestore();
    }
  });

  it("skips an unparseable header without reading any blocker", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const scan = readers({
        candidates: [candidate(21)],
        plan: () => taskPlan("12,,\n  - 13"),
      });
      const { input, dispatched } = makeInput({
        listDraftTasks: scan.listDraftTasks,
        listChangeFiles: scan.listChangeFiles,
        readFileAtRef: scan.readFileAtRef,
      });
      const result = await dispatchAgentEvent(closeEvent(), input);
      expect(result).toEqual({ dispatched: 1 });
      expect(dispatched.map((work) => work.role)).toEqual(["wipe"]);
      const lines = log.mock.calls.map((call) => call.join(" ")).join("\n");
      expect(lines).toContain("blocked_by unparseable");
    } finally {
      log.mockRestore();
    }
  });

  it("names the closed blocker by number when the event carries no title", async () => {
    const scan = readers({
      candidates: [candidate(21)],
      plan: () => taskPlan("12"),
    });
    const { input, dispatched } = makeInput({
      listDraftTasks: scan.listDraftTasks,
      listChangeFiles: scan.listChangeFiles,
      readFileAtRef: scan.readFileAtRef,
    });
    await dispatchAgentEvent(closeEvent({ title: "" }), input);
    const wake = dispatched.find((work) => work.role === "planner");
    expect(wake?.message).toContain("Blocker !12 closed without merging");
    expect(wake?.message).not.toContain('""');
  });
});

describe("merge handler — dependency wake on a merge", () => {
  it("wakes the waiting task's planner once, naming the merged blocker", async () => {
    const order: string[] = [];
    const dispatch = vi.fn(async (work: AgentWork) => {
      order.push(`${work.role}:${work.mrIid}:${work.reason}`);
    });
    const readMr = vi.fn(async () => ({
      id: 99,
      labels: [],
      state: "merged",
    }));
    const scan = readers({
      candidates: [candidate(21)],
      plan: () => taskPlan("12,99"),
      readMr,
    });
    const { input } = makeInput({
      dispatch,
      readMr,
      listDraftTasks: scan.listDraftTasks,
      listChangeFiles: scan.listChangeFiles,
      readFileAtRef: scan.readFileAtRef,
      subscriptionLine: "Subscribed by @maintainer on !12.",
    });
    const result = await dispatchAgentEvent(mergeEvent(), input);
    expect(result).toEqual({ dispatched: 2 });
    expect(order).toEqual([
      "wipe:12:mr_merged",
      "planner:21:dependency_merged",
    ]);

    const wake = dispatch.mock.calls[1][0];
    expect(wake).toMatchObject({
      projectId: "42",
      projectPath: "group/project",
      mrIid: 21,
      mrId: 9021,
      role: "planner",
      mode: "agent",
      reason: "dependency_merged",
      dependencyWake: { kind: "merged", blockerIid: 12 },
    });
    expect(wake.message).toContain("!12");
    expect(wake.message).toContain("Fix the thing");
    expect(wake.message).toContain("unblocked");
    expect(wake.message).not.toContain("Subscribed by");
    expect(wake.mrNotOpenAtWake).toBeUndefined();
    expect("mrNotOpenAtWake" in wake).toBe(false);
  });

  it("wakes nobody when one of two blockers merges, then once on the second", async () => {
    let merged = false;
    const readMr = vi.fn(async ({ mrIid }: { mrIid: number }) => ({
      id: mrIid,
      labels: [],
      state: merged ? "merged" : "open",
    }));
    const scan = readers({
      candidates: [candidate(21), candidate(22)],
      plan: (path) =>
        path.includes("task-21") ? taskPlan("12,99") : taskPlan("12,98"),
      readMr,
    });
    const first = makeInput({
      readMr,
      listDraftTasks: scan.listDraftTasks,
      listChangeFiles: scan.listChangeFiles,
      readFileAtRef: scan.readFileAtRef,
    });
    const firstResult = await dispatchAgentEvent(mergeEvent(), first.input);
    expect(firstResult).toEqual({ dispatched: 1 });
    expect(first.dispatched.map((work) => work.role)).toEqual(["wipe"]);

    merged = true;
    const second = makeInput({
      readMr,
      listDraftTasks: scan.listDraftTasks,
      listChangeFiles: scan.listChangeFiles,
      readFileAtRef: scan.readFileAtRef,
    });
    const secondResult = await dispatchAgentEvent(
      mergeEvent({ number: 98, id: 7710, title: "Second blocker" }),
      second.input,
    );
    expect(secondResult).toEqual({ dispatched: 2 });
    expect(second.dispatched.map((work) => work.role)).toEqual([
      "wipe",
      "planner",
    ]);
    expect(second.dispatched[1]?.mrIid).toBe(22);
    expect(second.dispatched[1]?.message).toContain("!98");
  });

  it("wakes nobody while another blocker is closed or unreadable", async () => {
    for (const outcome of ["closed", "unreadable"] as const) {
      const readMr = vi.fn(async () => {
        if (outcome === "unreadable") throw new Error("503 from GitLab");
        return { id: 99, labels: [], state: "closed" };
      });
      const scan = readers({
        candidates: [candidate(21)],
        plan: () => taskPlan("12,99"),
        readMr,
      });
      const { input, dispatched } = makeInput({
        readMr,
        listDraftTasks: scan.listDraftTasks,
        listChangeFiles: scan.listChangeFiles,
        readFileAtRef: scan.readFileAtRef,
      });
      const result = await dispatchAgentEvent(mergeEvent(), input);
      expect(result).toEqual({ dispatched: 1 });
      expect(dispatched.map((work) => work.role)).toEqual(["wipe"]);
      expect(scan.readFileAtRef).toHaveBeenCalledTimes(1);
    }
  });

  it("wakes nobody for an unrelated merge, a blocker-less task or a ready task", async () => {
    const scan = readers({
      candidates: [
        candidate(21),
        candidate(22, { labels: ["kit::task", "status::ready"] }),
        candidate(23),
      ],
      plan: (path) => {
        if (path.includes("task-21")) return taskPlan("99");
        if (path.includes("task-23")) return taskPlan();
        return taskPlan("12");
      },
    });
    const { input, dispatched } = makeInput({
      listDraftTasks: scan.listDraftTasks,
      listChangeFiles: scan.listChangeFiles,
      readFileAtRef: scan.readFileAtRef,
    });
    const result = await dispatchAgentEvent(mergeEvent(), input);
    expect(result).toEqual({ dispatched: 1 });
    expect(dispatched.map((work) => work.role)).toEqual(["wipe"]);
  });

  it("keeps the merge's count, entry line and log lines when no task lists the merger", async () => {
    const lines: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((...args) => {
      lines.push(args.map(String).join(" "));
    });
    try {
      const scan = readers({ candidates: [] });
      const { input, dispatched } = makeInput({
        listDraftTasks: scan.listDraftTasks,
        listChangeFiles: scan.listChangeFiles,
        readFileAtRef: scan.readFileAtRef,
      });
      const result = await dispatchAgentEvent(mergeEvent(), input);
      expect(result).toEqual({ dispatched: 1 });
      expect(dispatched).toHaveLength(1);
      expect(dispatched[0]?.role).toBe("wipe");
      expect(
        lines.filter((line) =>
          line ===
            "relay: mr project=42 mr=!12 action=merge labels=kit::task,status::ready-for-review"
        ),
      ).toHaveLength(1);
      expect(lines.some((line) => line.includes("dependency scan"))).toBe(false);
    } finally {
      log.mockRestore();
    }
  });

  it("performs no scan when the readers are not wired", async () => {
    const { input, dispatched } = makeInput();
    const result = await dispatchAgentEvent(mergeEvent(), input);
    expect(result).toEqual({ dispatched: 1 });
    expect(dispatched.map((work) => work.role)).toEqual(["wipe"]);
  });

  it("logs a failed listing once and still completes the merge", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const listDraftTasks = vi.fn(async () => {
        throw new Error("list failed: 502 from GitLab");
      });
      const { input, dispatched } = makeInput({
        apiToken: "glpat-secret-token",
        listDraftTasks,
        listChangeFiles: vi.fn(async () => []),
        readFileAtRef: vi.fn(async () => null),
      });
      const result = await dispatchAgentEvent(mergeEvent(), input);
      expect(result).toEqual({ dispatched: 1 });
      expect(dispatched.map((work) => work.role)).toEqual(["wipe"]);
      expect(listDraftTasks).toHaveBeenCalledTimes(1);
      const logged = error.mock.calls.map((call) => call.join(" ")).join("\n");
      expect(logged).toContain("dependency scan failed");
      expect(logged).toContain("mr=!12");
      expect(logged).toContain("list failed");
      expect(logged).not.toContain("glpat-secret-token");
    } finally {
      error.mockRestore();
    }
  });

  it("skips a candidate whose changed-file or plan read fails and still wakes another", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const scan = readers({
        candidates: [candidate(21), candidate(22), candidate(23)],
        files: (mrIid) => {
          if (mrIid === 21) throw new Error("diffs 502");
          return [`.slopkit/plans/tasks/task-${mrIid}/plan.md`];
        },
        plan: (path) => {
          if (path.includes("task-22")) throw new Error("file 502");
          return taskPlan("12");
        },
      });
      const { input, dispatched } = makeInput({
        listDraftTasks: scan.listDraftTasks,
        listChangeFiles: scan.listChangeFiles,
        readFileAtRef: scan.readFileAtRef,
      });
      const result = await dispatchAgentEvent(mergeEvent(), input);
      expect(result).toEqual({ dispatched: 2 });
      expect(dispatched.map((work) => work.role)).toEqual(["wipe", "planner"]);
      expect(dispatched[1]?.mrIid).toBe(23);
      const skipped = log.mock.calls.map((call) => call.join(" ")).join("\n");
      expect(skipped).toContain("candidate=!21");
      expect(skipped).toContain("changed files unreadable");
      expect(skipped).toContain("candidate=!22");
      expect(skipped).toContain("plan unreadable");
    } finally {
      error.mockRestore();
      log.mockRestore();
    }
  });

  it("skips unusable plans and logs no token or plan body", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const body = "PLAN-BODY-MARKER";
      const scan = readers({
        candidates: [
          candidate(21),
          candidate(22),
          candidate(23),
          candidate(24),
          candidate(25),
          candidate(26),
        ],
        files: (mrIid) => {
          if (mrIid === 21) return ["README.md"];
          if (mrIid === 22) {
            return [
              ".slopkit/plans/tasks/one/plan.md",
              ".slopkit/plans/tasks/two/plan.md",
            ];
          }
          if (mrIid === 23) {
            return [".slopkit/plans/tasks/../../etc/plan.md"];
          }
          return [`.slopkit/plans/tasks/task-${mrIid}/plan.md`];
        },
        plan: (path) => {
          if (path.includes("task-24")) return null;
          if (path.includes("task-25")) return `${taskPlan("0")}${body}`;
          if (path.includes("task-26")) return taskPlan("-12,12");
          return taskPlan("12");
        },
      });
      const readMr = vi.fn(
        async (_opts: { projectId: string; mrIid: number; token: string }) => ({
          id: 99,
          labels: [],
          state: "open",
        }),
      );
      const { input, dispatched } = makeInput({
        readMr,
        listDraftTasks: scan.listDraftTasks,
        listChangeFiles: scan.listChangeFiles,
        readFileAtRef: scan.readFileAtRef,
      });
      const result = await dispatchAgentEvent(mergeEvent(), input);
      expect(result).toEqual({ dispatched: 1 });
      expect(dispatched.map((work) => work.role)).toEqual(["wipe"]);
      // The invalid task-plan path is refused and the plan is never read.
      expect(scan.readFileAtRef).not.toHaveBeenCalledWith(
        expect.objectContaining({
          path: ".slopkit/plans/tasks/../../etc/plan.md",
        }),
      );
      // Malformed or non-positive blocker entries cause no blocker read;
      // the only read is the merge's own label clear on !12.
      expect(readMr.mock.calls.map((call) => call[0].mrIid)).toEqual([12]);
      const lines = log.mock.calls.map((call) => call.join(" ")).join("\n");
      expect(lines).toContain("candidate=!21 reason=no task plan file");
      expect(lines).toContain("candidate=!22 reason=2 task plan files");
      expect(lines).toContain("candidate=!23 reason=no task plan file");
      expect(lines).toContain("candidate=!24 reason=task plan missing at head");
      expect(lines).toContain("candidate=!25 reason=blocked_by unparseable");
      expect(lines).toContain("candidate=!26 reason=blocked_by unparseable");
      expect(lines).not.toContain("PLAN-BODY-MARKER");
      expect(lines).not.toContain("token");
    } finally {
      log.mockRestore();
    }
  });

  it("accepts a single blocker and ignores duplicate numbers", async () => {
    const scan = readers({
      candidates: [candidate(21)],
      plan: () => taskPlan("12, 12"),
    });
    const { input, dispatched } = makeInput({
      listDraftTasks: scan.listDraftTasks,
      listChangeFiles: scan.listChangeFiles,
      readFileAtRef: scan.readFileAtRef,
    });
    const result = await dispatchAgentEvent(mergeEvent(), input);
    expect(result).toEqual({ dispatched: 2 });
    expect(dispatched[1]?.role).toBe("planner");
  });

  it("names the merged blocker by number when the event carries no title", async () => {
    const scan = readers({
      candidates: [candidate(21)],
      plan: () => taskPlan("12"),
    });
    const { input, dispatched } = makeInput({
      listDraftTasks: scan.listDraftTasks,
      listChangeFiles: scan.listChangeFiles,
      readFileAtRef: scan.readFileAtRef,
    });
    await dispatchAgentEvent(mergeEvent({ title: "" }), input);
    const wake = dispatched.find((work) => work.role === "planner");
    expect(wake?.message).toContain("Blocker !12 merged");
    expect(wake?.message).not.toContain('""');
  });
});

describe("shared dependency scan seam", () => {
  const trigger = { kind: "closed" as const, mrIid: 12 };

  it("wakes a merge only when every listed blocker is merged", async () => {
    const readMr = vi.fn(async ({ mrIid }: { mrIid: number }) => ({
      id: mrIid,
      labels: [],
      state: mrIid === 99 ? "merged" : "open",
    }));
    const scan = readers({
      candidates: [candidate(21), candidate(22)],
      plan: (path) =>
        path.includes("task-21") ? taskPlan("12,99") : taskPlan("12,98"),
      readMr,
    });
    const delivered: AgentWork[] = [];
    const woken = await wakeDependentTasks({
      projectId: "42",
      token: "token",
      trigger: { kind: "merged", mrIid: 12, mrTitle: "Fix the thing" },
      gate: "all-blockers-merged",
      readers: scan,
      dispatchDeps: runtimeDeps(),
      deliver: async (work) => {
        delivered.push(work);
      },
    });
    expect(woken).toBe(1);
    expect(delivered.map((work) => work.mrIid)).toEqual([21]);
    expect(delivered[0]).toMatchObject({
      reason: "dependency_merged",
      dependencyWake: { kind: "merged", blockerIid: 12 },
    });
    expect(delivered[0]?.message).toContain("the task is unblocked");
    // The other blocker is read once and cached across candidates.
    expect(
      readMr.mock.calls.map((call) => call[0].mrIid).sort((a, b) => a - b),
    ).toEqual([98, 99]);
  });

  it("does not wake a merge while another blocker is closed or unreadable", async () => {
    for (const outcome of ["closed", "unreadable"] as const) {
      const readMr = vi.fn(async () => {
        if (outcome === "unreadable") throw new Error("403");
        return { id: 99, labels: [], state: "closed" };
      });
      const scan = readers({
        candidates: [candidate(21)],
        plan: () => taskPlan("12,99"),
        readMr,
      });
      const deliver = vi.fn(async () => {});
      const log = vi.spyOn(console, "log").mockImplementation(() => {});
      try {
        const woken = await wakeDependentTasks({
          projectId: "42",
          token: "token",
          trigger: { kind: "merged", mrIid: 12 },
          gate: "all-blockers-merged",
          readers: scan,
          dispatchDeps: runtimeDeps(),
          deliver,
        });
        expect(woken).toBe(0);
        expect(deliver).not.toHaveBeenCalled();
      } finally {
        log.mockRestore();
      }
    }
  });

  it("wakes regardless of another blocker under the close gate", async () => {
    const readMr = vi.fn(async () => ({
      id: 99,
      labels: [],
      state: "open",
    }));
    const scan = readers({
      candidates: [candidate(21)],
      plan: () => taskPlan("12,99"),
      readMr,
    });
    const deliver = vi.fn(async () => {});
    const woken = await wakeDependentTasks({
      projectId: "42",
      token: "token",
      trigger,
      gate: "on-listed-blocker",
      readers: scan,
      dispatchDeps: runtimeDeps(),
      deliver,
    });
    expect(woken).toBe(1);
    expect(readMr).not.toHaveBeenCalled();
    expect(deliver).toHaveBeenCalledTimes(1);
  });

  it("counts the candidates its ceiling skipped and wakes none of them", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const scan = readers({
        candidates: [candidate(21), candidate(22), candidate(23)],
        plan: () => taskPlan("12"),
      });
      const delivered: AgentWork[] = [];
      const woken = await wakeDependentTasks({
        projectId: "42",
        token: "token",
        trigger,
        gate: "on-listed-blocker",
        readers: scan,
        dispatchDeps: runtimeDeps(),
        deliver: async (work) => {
          delivered.push(work);
        },
        limits: { maxCandidates: 1 },
      });
      expect(woken).toBe(1);
      expect(delivered.map((work) => work.mrIid)).toEqual([21]);
      const lines = log.mock.calls.map((call) => call.join(" ")).join("\n");
      expect(lines).toContain("dependency scan ceiling");
      expect(lines).toContain("skipped=2");
    } finally {
      log.mockRestore();
    }
  });

  it("stops at the read ceiling and logs the skipped candidates", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      const scan = readers({
        candidates: [candidate(21), candidate(22)],
        plan: () => taskPlan("12"),
      });
      const delivered: AgentWork[] = [];
      const woken = await wakeDependentTasks({
        projectId: "42",
        token: "token",
        trigger,
        gate: "on-listed-blocker",
        readers: scan,
        dispatchDeps: runtimeDeps(),
        deliver: async (work) => {
          delivered.push(work);
        },
        limits: { maxReads: 2 },
      });
      expect(woken).toBe(1);
      expect(delivered.map((work) => work.mrIid)).toEqual([21]);
      const lines = log.mock.calls.map((call) => call.join(" ")).join("\n");
      expect(lines).toContain("dependency scan ceiling");
      expect(lines).toContain("skipped=1");
    } finally {
      log.mockRestore();
    }
  });

  it("reads a plan on a non-conventional branch from the changed files", async () => {
    const scan = readers({
      candidates: [
        candidate(21, {
          headSha: undefined,
          sourceBranch: "feature/weird-branch-name",
        }),
      ],
      plan: () => taskPlan("12"),
    });
    const woken = await wakeDependentTasks({
      projectId: "42",
      token: "token",
      trigger,
      gate: "on-listed-blocker",
      readers: scan,
      dispatchDeps: runtimeDeps(),
      deliver: async () => {},
    });
    expect(woken).toBe(1);
    expect(scan.readFileAtRef).toHaveBeenCalledWith({
      projectId: "42",
      path: ".slopkit/plans/tasks/task-21/plan.md",
      ref: "feature/weird-branch-name",
      token: "token",
    });
  });

  it("keeps waking other candidates when one delivery fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const scan = readers({
        candidates: [candidate(21), candidate(22)],
        plan: () => taskPlan("12"),
      });
      const delivered: number[] = [];
      const woken = await wakeDependentTasks({
        projectId: "42",
        token: "token",
        trigger,
        gate: "on-listed-blocker",
        readers: scan,
        dispatchDeps: runtimeDeps(),
        deliver: async (work) => {
          if (work.mrIid === 21) throw new Error("dispatch failed");
          delivered.push(work.mrIid);
        },
      });
      expect(woken).toBe(1);
      expect(delivered).toEqual([22]);
      const logged = error.mock.calls.map((call) => call.join(" ")).join("\n");
      expect(logged).toContain("dependency wake failed");
      expect(logged).toContain("candidate=!21");
    } finally {
      error.mockRestore();
    }
  });

  it("sends every blocker read to the trigger's own project", async () => {
    const readMr = vi.fn(async () => ({
      id: 99,
      labels: [],
      state: "merged",
    }));
    const scan = readers({
      candidates: [candidate(21)],
      plan: () => taskPlan("12,99"),
      readMr,
    });
    await wakeDependentTasks({
      projectId: "42",
      token: "token",
      trigger: { kind: "merged", mrIid: 12 },
      gate: "all-blockers-merged",
      readers: scan,
      dispatchDeps: runtimeDeps(),
      deliver: async () => {},
    });
    expect(readMr).toHaveBeenCalledWith({
      projectId: "42",
      mrIid: 99,
      token: "token",
    });
    expect(scan.listChangeFiles).toHaveBeenCalledWith({
      projectId: "42",
      mrIid: 21,
      token: "token",
    });
    expect(scan.readFileAtRef).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "42", token: "token" }),
    );
  });

  it("shares one header contract with task 1's handoff decision and scan", async () => {
    const plan = taskPlan("442,443");
    const blocked = parseBlockedBy(plan);
    expect(blocked).toEqual({ kind: "list", mrIids: [442, 443] });
    // Task 1's handoff holds while either blocker is open.
    const handoff = decideBlockedHandoff(
      blocked,
      new Map([[442, "merged"], [443, "open"]]),
    );
    expect(handoff.kind).toBe("wait");

    const readMr = vi.fn(async ({ mrIid }: { mrIid: number }) => ({
      id: mrIid,
      labels: [],
      state: "open",
    }));
    const scan = readers({
      candidates: [candidate(445)],
      plan: () => plan,
      readMr,
    });
    const deliver = vi.fn(async () => {});
    const woken = await wakeDependentTasks({
      projectId: "42",
      token: "token",
      trigger: { kind: "merged", mrIid: 442 },
      gate: "all-blockers-merged",
      readers: scan,
      dispatchDeps: runtimeDeps(),
      deliver,
    });
    expect(woken).toBe(0);
    expect(deliver).not.toHaveBeenCalled();
  });

  it("wakes for the !428 fixture: task 4 lists task 3's merge request alone", async () => {
    const plan = taskPlan("444");
    // Task 1's handoff holds task 4 at draft while !444 is open.
    const blocked = parseBlockedBy(plan);
    expect(
      decideBlockedHandoff(blocked, new Map([[444, "open"]])).kind,
    ).toBe("wait");
    const readMr = vi.fn(async () => ({
      id: 444,
      labels: [],
      state: "merged",
    }));
    const scan = readers({
      candidates: [candidate(445)],
      plan: () => plan,
      readMr,
    });
    const delivered: AgentWork[] = [];
    const woken = await wakeDependentTasks({
      projectId: "42",
      token: "token",
      trigger: { kind: "merged", mrIid: 444, mrTitle: "Task 3" },
      gate: "all-blockers-merged",
      readers: scan,
      dispatchDeps: runtimeDeps(),
      deliver: async (work) => {
        delivered.push(work);
      },
    });
    expect(woken).toBe(1);
    expect(delivered.map((work) => work.mrIid)).toEqual([445]);
  });
});
