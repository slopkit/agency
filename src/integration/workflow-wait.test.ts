import { describe, expect, it, vi } from "vitest";
import { agentUsernameForRole } from "../agents/role-username.ts";
import {
  branchLookupPath,
  branchWaitDecision,
  commitFromAgentRole,
  createOnceBranchIsSeen,
  deliveryShape,
  deliveryShapeLogLine,
  HUMAN_QUESTION_LABEL,
  humanQuestionFinding,
  isAgentNote,
  isAgentReportNote,
  isSplitChildMr,
  labelEventFromAgentRole,
  labelsIncludeAny,
  missingNamespaceMessage,
  noteAfter,
  pickNamespace,
  pickSplitChildMr,
  pollUntil,
  PollFinding,
  scaffolderHandedOff,
  settleDelivery,
} from "./workflow-wait.ts";

describe("agentUsernameForRole", () => {
  it("maps a role to the bot-* identity", () => {
    expect(agentUsernameForRole("scaffolder")).toBe("bot-scaffolder");
    expect(agentUsernameForRole("developer")).toBe("bot-developer");
  });
});

describe("isAgentNote", () => {
  it("accepts a human note from that kit role", () => {
    expect(
      isAgentNote(
        { system: false, author: { username: "bot-scaffolder" } },
        "scaffolder",
      ),
    ).toBe(true);
  });

  it("rejects system notes and other authors", () => {
    expect(
      isAgentNote(
        { system: true, author: { username: "bot-scaffolder" } },
        "scaffolder",
      ),
    ).toBe(false);
    expect(
      isAgentNote(
        { system: false, author: { username: "bot-planner" } },
        "scaffolder",
      ),
    ).toBe(false);
  });
});

describe("commitFromAgentRole", () => {
  it("matches kit username in author or committer fields", () => {
    expect(
      commitFromAgentRole(
        { author_email: "bot-scaffolder@slopkit.dev" },
        "scaffolder",
      ),
    ).toBe(true);
    expect(
      commitFromAgentRole({ committer_name: "bot-developer" }, "developer"),
    ).toBe(true);
  });

  it("rejects other authors", () => {
    expect(
      commitFromAgentRole({ author_name: "SlopKit Integration" }, "scaffolder"),
    ).toBe(false);
  });
});

describe("isSplitChildMr", () => {
  it("finds a task or epic that is not the spec MR", () => {
    expect(
      isSplitChildMr({ iid: 4, labels: ["kit::task", "status::draft"] }, 2),
    ).toBe(true);
    expect(
      isSplitChildMr({ iid: 5, labels: ["kit::epic", "status::draft"] }, 2),
    ).toBe(true);
  });

  it("ignores the spec MR and unrelated MRs", () => {
    expect(
      isSplitChildMr({ iid: 2, labels: ["kit::spec", "kit::task"] }, 2),
    ).toBe(false);
    expect(isSplitChildMr({ iid: 7, labels: ["status::draft"] }, 2)).toBe(
      false,
    );
  });
});

describe("pickSplitChildMr", () => {
  it("prefers a task over an epic", () => {
    const picked = pickSplitChildMr(
      [
        { iid: 3, labels: ["kit::epic", "status::draft"] },
        { iid: 4, labels: ["kit::task", "status::draft"] },
      ],
      2,
    );
    expect(picked?.iid).toBe(4);
  });

  it("returns null when nothing split", () => {
    expect(
      pickSplitChildMr([{ iid: 2, labels: ["kit::spec"] }], 2),
    ).toBeNull();
  });
});

describe("deliveryShape", () => {
  it("takes a retyped task even when kit::spec is still carried", () => {
    expect(deliveryShape(["kit::task", "status::draft"])).toEqual({
      kind: "task",
    });
    expect(deliveryShape(["kit::spec", "kit::task", "status::draft"])).toEqual(
      { kind: "task" },
    );
  });

  it("takes a retyped epic even when kit::spec is still carried", () => {
    expect(deliveryShape(["kit::epic", "status::draft"])).toEqual({
      kind: "epic",
    });
    expect(deliveryShape(["kit::spec", "kit::epic", "status::draft"])).toEqual(
      { kind: "epic" },
    );
  });

  it("keeps the split path for a merge request that still carries kit::spec", () => {
    expect(deliveryShape(["kit::spec", "status::draft"])).toEqual({
      kind: "split",
    });
  });

  it("prefers a task when both work-item kinds are carried", () => {
    expect(deliveryShape(["kit::spec", "kit::epic", "kit::task"])).toEqual({
      kind: "task",
    });
  });

  it("names no shape when no kit kind is carried", () => {
    expect(deliveryShape(["status::draft"])).toBeNull();
    expect(deliveryShape([])).toBeNull();
  });
});

describe("settleDelivery", () => {
  const child = { iid: 6, labels: ["kit::task", "status::draft"] };
  const graceMs = 30_000;

  it("gives a spec a bounded grace for a retype label before the split path", () => {
    expect(
      settleDelivery(deliveryShape(["kit::spec"]), {
        splitChild: null,
        specWaitMs: graceMs - 1,
        graceMs,
      }),
    ).toBeNull();
  });

  it("falls back to the split path once the grace is spent with no retype label", () => {
    expect(
      settleDelivery(deliveryShape(["kit::spec"]), {
        splitChild: null,
        specWaitMs: graceMs,
        graceMs,
      }),
    ).toEqual({ kind: "split", child: null });
  });

  it("settles a spec with an already opened split child at once", () => {
    expect(
      settleDelivery(deliveryShape(["kit::spec"]), {
        splitChild: child,
        specWaitMs: 0,
        graceMs,
      }),
    ).toEqual({ kind: "split", child });
  });

  it("settles a retyped task or epic without any child or grace", () => {
    expect(
      settleDelivery(deliveryShape(["kit::spec", "kit::task"]), {
        splitChild: null,
        specWaitMs: 0,
        graceMs,
      }),
    ).toEqual({ kind: "task" });
    expect(
      settleDelivery(deliveryShape(["kit::spec", "kit::epic"]), {
        splitChild: null,
        specWaitMs: 0,
        graceMs,
      }),
    ).toEqual({ kind: "epic" });
  });

  it("never settles a merge request carrying no kit kind", () => {
    expect(
      settleDelivery(deliveryShape(["status::draft"]), {
        splitChild: child,
        specWaitMs: graceMs,
        graceMs,
      }),
    ).toBeNull();
  });
});

describe("deliveryShapeLogLine", () => {
  it("names the retyped shape and the merge request it continues on", () => {
    expect(deliveryShapeLogLine({ kind: "task" }, 5)).toBe(
      "delivery shape: retyped kit::task; continuing on !5",
    );
    expect(deliveryShapeLogLine({ kind: "epic" }, 5)).toBe(
      "delivery shape: retyped kit::epic; continuing on !5",
    );
  });

  it("names a split and the child it continues on", () => {
    expect(deliveryShapeLogLine({ kind: "split" }, 6)).toBe(
      "delivery shape: split; continuing on !6",
    );
  });
});

describe("labelEventFromAgentRole", () => {
  it("matches only the role's own bot identity", () => {
    expect(
      labelEventFromAgentRole(
        { user: { username: "bot-scaffolder" } },
        "scaffolder",
      ),
    ).toBe(true);
    expect(
      labelEventFromAgentRole(
        { user: { username: "slopkit-integration" } },
        "scaffolder",
      ),
    ).toBe(false);
    expect(
      labelEventFromAgentRole(
        { user: { username: "bot-planner" } },
        "scaffolder",
      ),
    ).toBe(false);
    expect(labelEventFromAgentRole({ user: null }, "scaffolder")).toBe(false);
  });
});

describe("scaffolderHandedOff", () => {
  const snapshot = { noteId: 10, labelEventCount: 1 };
  const startNote = {
    id: 11,
    system: false,
    author: { username: "bot-scaffolder" },
    body: "Retyping the spec.\n\n<!-- kit:start-note -->",
  };
  const reportNote = {
    id: 12,
    system: false,
    author: { username: "bot-scaffolder" },
    body: "Downgraded this spec to kit::task in place.",
  };
  const oldLabelEvent = {
    action: "add",
    label: { name: "status::draft" },
    user: { username: "slopkit-integration" },
  };
  const scaffolderLabelEvent = {
    action: "add",
    label: { name: "kit::task" },
    user: { username: "bot-scaffolder" },
  };
  const suiteLabelEvent = {
    action: "add",
    label: { name: "status::draft" },
    user: { username: "slopkit-integration" },
  };

  it("does not end on a start note alone", () => {
    expect(scaffolderHandedOff([startNote], [oldLabelEvent], snapshot))
      .toBe(false);
  });

  it("ends on a report note newer than the snapshot", () => {
    expect(
      scaffolderHandedOff([startNote, reportNote], [oldLabelEvent], snapshot),
    ).toBe(true);
  });

  it("ignores a report note from before the wait began", () => {
    expect(
      scaffolderHandedOff([{ ...reportNote, id: 10 }], [oldLabelEvent], snapshot),
    ).toBe(false);
  });

  it("ends on a label change the scaffolder made after the snapshot", () => {
    expect(
      scaffolderHandedOff([startNote], [oldLabelEvent, scaffolderLabelEvent], snapshot),
    ).toBe(true);
  });

  it("ignores a label change that was already in the history at wait entry", () => {
    expect(scaffolderHandedOff([startNote], [scaffolderLabelEvent], snapshot))
      .toBe(false);
  });

  it("ignores a label change by another identity, including the suite's re-kick", () => {
    expect(
      scaffolderHandedOff([], [oldLabelEvent, suiteLabelEvent], snapshot),
    ).toBe(false);
    expect(
      scaffolderHandedOff([], [
        oldLabelEvent,
        {
          action: "remove",
          label: { name: "status::draft" },
          user: { username: "bot-planner" },
        },
      ], snapshot),
    ).toBe(false);
  });

  it("leaves the wait running when the label-event read failed", () => {
    expect(scaffolderHandedOff([startNote], null, snapshot)).toBe(false);
    expect(scaffolderHandedOff([], null, snapshot)).toBe(false);
  });

  it("does not count another role's report note", () => {
    expect(
      scaffolderHandedOff([{
        id: 12,
        system: false,
        author: { username: "bot-planner" },
        body: "Planned.",
      }], [oldLabelEvent], snapshot),
    ).toBe(false);
  });
});

describe("labelsIncludeAny", () => {
  it("is true when any wanted label is present", () => {
    expect(
      labelsIncludeAny(
        ["kit::task", "status::approved"],
        ["status::approved", "status::changes-requested"],
      ),
    ).toBe(true);
    expect(
      labelsIncludeAny(
        ["kit::task", "status::ready"],
        ["status::approved", "status::changes-requested"],
      ),
    ).toBe(false);
  });
});

describe("pollUntil", () => {
  it("returns the first non-null probe value", async () => {
    let n = 0;
    const value = await pollUntil(
      async () => {
        n += 1;
        return n >= 2 ? "ok" : null;
      },
      { timeoutMs: 1000, intervalMs: 1, label: "ok", sleep: async () => {} },
    );
    expect(value).toBe("ok");
    expect(n).toBe(2);
  });

  it("throws after timeout", async () => {
    await expect(
      pollUntil(async () => null, {
        timeoutMs: 5,
        intervalMs: 1,
        label: "never",
        sleep: async () => {},
      }),
    ).rejects.toThrow(/never timed out/);
  });

  it("fires onTimeout once, before throwing", async () => {
    const order: string[] = [];
    const onTimeout = vi.fn(async () => {
      order.push("timeout");
    });
    let atThrow: string[] | null = null;
    try {
      await pollUntil(async () => null, {
        timeoutMs: 5,
        intervalMs: 1,
        label: "never",
        onTimeout,
        sleep: async () => {},
      });
    } catch {
      atThrow = [...order];
    }
    expect(atThrow).toEqual(["timeout"]);
    expect(onTimeout).toHaveBeenCalledTimes(1);
  });

  it("does not call onTimeout when the probe succeeds", async () => {
    const onTimeout = vi.fn();
    const value = await pollUntil(async () => "ok", {
      timeoutMs: 1000,
      intervalMs: 1,
      label: "ok",
      onTimeout,
      sleep: async () => {},
    });
    expect(value).toBe("ok");
    expect(onTimeout).not.toHaveBeenCalled();
  });

  it("retries when the probe throws and returns once it succeeds", async () => {
    let n = 0;
    const value = await pollUntil(
      async () => {
        n += 1;
        if (n === 1) throw new Error("GET notes → 500");
        return "ok";
      },
      { timeoutMs: 1000, intervalMs: 1, label: "notes", sleep: async () => {} },
    );
    expect(value).toBe("ok");
    expect(n).toBe(2);
  });
});

describe("branchWaitDecision", () => {
  const context = { branch: "spec/demo", project: 1142 };
  const deadline = 900_000;
  const notFound = {
    kind: "not-found" as const,
    detail: "GET /projects/1142/repository/branches/spec%2Fdemo → 404: Branch Not Found",
  };

  it("encodes the branch name as one path segment", () => {
    expect(branchLookupPath(1142, "spec/demo")).toBe(
      "/projects/1142/repository/branches/spec%2Fdemo",
    );
  });

  it("keeps waiting while the branch lookup answers not-found", () => {
    expect(branchWaitDecision(notFound, 0, deadline, context)).toEqual({
      verdict: "wait",
    });
    expect(branchWaitDecision(notFound, deadline - 1, deadline, context))
      .toEqual({ verdict: "wait" });
  });

  it("ends the wait when GitLab reports the branch", () => {
    expect(
      branchWaitDecision({ kind: "present" }, 4_000, deadline, context),
    ).toEqual({ verdict: "present" });
  });

  it("fails at once on any error other than not-found", () => {
    const forbidden = branchWaitDecision(
      {
        kind: "error",
        detail: "GET /projects/1142/repository/branches/spec%2Fdemo → 403: Forbidden",
      },
      0,
      deadline,
      context,
    );
    expect(forbidden.verdict).toBe("fail");
    expect(forbidden.verdict === "fail" && forbidden.message).toContain(
      "403: Forbidden",
    );
    expect(
      branchWaitDecision(
        {
          kind: "error",
          detail: "GET /projects/1142/repository/branches/spec%2Fdemo → 500: boom",
        },
        0,
        deadline,
        context,
      ).verdict,
    ).toBe("fail");
  });

  it("fails at the deadline naming the branch, the project and the last answer", () => {
    const decision = branchWaitDecision(notFound, deadline, deadline, context);
    expect(decision.verdict).toBe("fail");
    if (decision.verdict !== "fail") return;
    expect(decision.message).toContain("spec/demo");
    expect(decision.message).toContain("1142");
    expect(decision.message).toContain("404: Branch Not Found");
    expect(decision.message).toContain("after 900s");
  });
});

describe("humanQuestionFinding", () => {
  const events = [
    {
      action: "add",
      label: { name: "status::ready-for-review" },
      user: { username: "bot-developer" },
      created_at: "2026-11-11T17:04:38.000Z",
    },
    {
      action: "add",
      label: { name: "human::question" },
      user: { username: "bot-planner" },
      created_at: "2026-11-11T17:04:40.390Z",
    },
  ];

  it("names the label, the asker, and when it was applied", () => {
    const finding = humanQuestionFinding(
      ["kit::task", "status::testing", "human::question"],
      events,
    );
    expect(finding?.message).toContain("human::question");
    expect(finding?.message).toContain("@bot-planner");
    expect(finding?.message).toContain("2026-11-11T17:04:40.390Z");
  });

  it("carries the asker so a caller can tell whose question it is", () => {
    expect(
      humanQuestionFinding(["human::question"], events)?.asker,
    ).toBe("bot-planner");
  });

  it("is quiet on an MR without the question", () => {
    expect(humanQuestionFinding(["kit::task", "status::ready"], events))
      .toBeNull();
  });

  it("still finds the label when the events could not be read", () => {
    const finding = humanQuestionFinding([HUMAN_QUESTION_LABEL], null);
    expect(finding?.message).toContain("human::question");
    expect(finding?.message).toContain("asker is unknown");
    expect(finding?.message).toContain("unreadable");
    expect(finding?.asker).toBeUndefined();
  });

  it("does not name an asker when no add event recorded one", () => {
    const finding = humanQuestionFinding(["human::question"], [
      {
        action: "remove",
        label: { name: "human::question" },
        user: { username: "someone" },
        created_at: "2026-11-11T17:10:00.000Z",
      },
    ]);
    expect(finding?.message).toContain("no add event recorded");
  });
});

describe("pollUntil findings", () => {
  it("ends the poll on the read that found it, spending no deadline", async () => {
    let clock = 0;
    const sleep = vi.fn(async (ms: number) => {
      clock += ms;
    });
    const probe = vi.fn(async () => {
      throw new PollFinding("human::question is open");
    });
    await expect(
      pollUntil(probe, {
        timeoutMs: 900_000,
        intervalMs: 2_000,
        label: "tester resolution on !2",
        now: () => clock,
        sleep,
      }),
    ).rejects.toThrow(/human::question is open/);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(clock).toBe(0);
  });
});

describe("noteAfter", () => {
  it("rejects a note older than the snapshot — the recorded failure", () => {
    expect(noteAfter({ id: 10, body: "Implemented and pushed." }, 12)).toBe(
      undefined,
    );
  });

  it("rejects a note at the snapshot id: it is the one already read", () => {
    expect(noteAfter({ id: 12 }, 12)).toBeUndefined();
  });

  it("rejects a note with no id rather than letting it satisfy the wait", () => {
    expect(noteAfter({ body: "Merge blocked: human::approved is missing" }, 0))
      .toBeUndefined();
  });

  it("accepts a note newer than the snapshot", () => {
    const note = { id: 13, body: "Merge blocked: human::approved is missing" };
    expect(noteAfter(note, 12)).toBe(note);
  });

  it("rejects an absent note", () => {
    expect(noteAfter(undefined, 12)).toBeUndefined();
  });
});

describe("pickNamespace", () => {
  it("matches full_path or path exactly", () => {
    const hit = { id: 158, path: "dev-agency", full_path: "dev-agency" };
    expect(pickNamespace("dev-agency", [
      { id: 365, path: "slopkit", full_path: "slopkit" },
      hit,
    ])).toEqual(hit);
    expect(pickNamespace("slopkit/dev-agency", [
      { id: 9, path: "dev-agency", full_path: "slopkit/dev-agency" },
    ])).toEqual({
      id: 9,
      path: "dev-agency",
      full_path: "slopkit/dev-agency",
    });
  });

  it("does not fall back to an unrelated search hit", () => {
    expect(pickNamespace("dev-agency", [
      { id: 365, path: "slopkit", full_path: "slopkit" },
    ])).toBeUndefined();
    expect(pickNamespace("dev-agency", [])).toBeUndefined();
  });
});

describe("missingNamespaceMessage", () => {
  it("says the token cannot see the cleanup group", () => {
    expect(missingNamespaceMessage("dev-agency")).toMatch(
      /GITLAB_GROUP_ACCESS_TOKEN cannot see group "dev-agency"/,
    );
  });
});

describe("pollUntil transient outages", () => {
  it("does not spend the timeout budget while GitLab is down", async () => {
    let clock = 0;
    const result = await pollUntil(
      async () => {
        if (clock < 60_000) throw new Error("GET notes → 503: no available server");
        return "ok";
      },
      {
        timeoutMs: 1_000,
        intervalMs: 1_000,
        label: "notes",
        isTransient: () => true,
        now: () => clock,
        sleep: async (ms) => {
          clock += ms;
        },
      },
    );
    expect(result).toBe("ok");
    expect(clock).toBeGreaterThan(1_000);
  });

  it("reapplies the timeout after maxTransientMs", async () => {
    let clock = 0;
    await expect(
      pollUntil(
        async () => {
          throw new Error("GET notes → 503: no available server");
        },
        {
          timeoutMs: 1_000,
          intervalMs: 1_000,
          maxTransientMs: 2_000,
          label: "notes",
          isTransient: () => true,
          now: () => clock,
          sleep: async (ms) => {
            clock += ms;
          },
        },
      ),
    ).rejects.toThrow(/notes timed out/);
    expect(clock).toBeGreaterThanOrEqual(3_000);
  });
});

describe("pollUntil last error", () => {
  it("includes the last probe error when it keeps failing until timeout", async () => {
    await expect(
      pollUntil(
        async () => {
          throw new Error("GET notes → 500");
        },
        {
          timeoutMs: 5,
          intervalMs: 1,
          label: "bot-scaffolder on !1",
          sleep: async () => {},
        },
      ),
    ).rejects.toThrow(/bot-scaffolder on !1 timed out.*GET notes → 500/);
  });
});

describe("isAgentReportNote", () => {
  const startNote = {
    system: false,
    author: { username: "bot-developer" },
    body: "Rework the anchor.\n\n<!-- kit:start-note -->",
  };

  it("does not count an announcement as work", () => {
    expect(isAgentNote(startNote, "developer")).toBe(true);
    expect(isAgentReportNote(startNote, "developer")).toBe(false);
  });

  it("counts the report that closes the run", () => {
    expect(
      isAgentReportNote(
        {
          system: false,
          author: { username: "bot-developer" },
          body: "Pushed 0e4b707 and moved to ready-for-review.",
        },
        "developer",
      ),
    ).toBe(true);
  });

  it("keeps the authorship and system rules", () => {
    expect(
      isAgentReportNote(
        { system: false, author: { username: "bot-planner" }, body: "done" },
        "developer",
      ),
    ).toBe(false);
    expect(
      isAgentReportNote(
        { system: true, author: { username: "bot-developer" }, body: "done" },
        "developer",
      ),
    ).toBe(false);
  });
});

describe("createOnceBranchIsSeen", () => {
  const notSeen =
    'POST /projects/1146/merge_requests → 400: {"message":{"source_branch":["does not exist"]}}';

  /** Runs the create against scripted answers: a string is an error. */
  async function attempt(answers: (string | { iid: number })[]) {
    let clock = 0;
    let calls = 0;
    const result = await createOnceBranchIsSeen(
      async () => {
        const answer = answers[Math.min(calls++, answers.length - 1)]!;
        if (typeof answer === "string") throw new Error(answer);
        return answer;
      },
      {
        timeoutMs: 60_000,
        intervalMs: 15_000,
        label: "merge request from spec/demo",
        now: () => clock,
        sleep: async (ms) => {
          clock += ms;
        },
      },
    ).catch((error: Error) => error.message);
    return { result, calls };
  }

  it("tries again while GitLab has not seen the branch", async () => {
    expect(await attempt([notSeen, notSeen, { iid: 1 }])).toEqual({
      result: { iid: 1 },
      calls: 3,
    });
  });

  it("fails at once on any other answer", async () => {
    for (
      const other of [
        'POST /projects/1146/merge_requests → 400: {"message":{"target_branch":["does not exist"]}}',
        'POST /projects/1146/merge_requests → 400: {"message":{"source_branch":["does not exist"],"title":["is too long"]}}',
        'POST /projects/1146/merge_requests → 409: {"message":["Another open merge request already exists"]}',
        "fetch failed",
      ]
    ) {
      expect(await attempt([other, { iid: 1 }])).toEqual({
        result: other,
        calls: 1,
      });
    }
  });

  it("gives up at the deadline with GitLab's answer", async () => {
    const { result, calls } = await attempt([notSeen]);
    expect(result).toContain(notSeen);
    expect(calls).toBe(5);
  });
});
