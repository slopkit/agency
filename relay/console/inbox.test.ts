import { describe, expect, it } from "vitest";
import {
  buildInbox,
  classify,
  kindOf,
  roleFromSessionName,
  statusTone,
  type ConsoleMr,
} from "./inbox.ts";
import { KIT, STATUS } from "../../src/gitlab/labels.ts";

function mr(partial: Partial<ConsoleMr> = {}): ConsoleMr {
  return {
    projectId: 8,
    projectPath: "slopkit/agency",
    iid: 55,
    title: "Give the operator the full session-control tool surface",
    webUrl: "https://gitlab.example/slopkit/agency/-/merge_requests/55",
    sourceBranch: "plan/operator-tool-surface-parity",
    kind: "task",
    status: STATUS.readyForReview,
    question: false,
    rounds: 2,
    roundBudget: 5,
    session: null,
    updatedAt: null,
    ...partial,
  };
}

describe("kindOf", () => {
  it("prefers protector over spec", () => {
    expect(kindOf([KIT.spec, KIT.protector])).toBe("protector");
  });

  it("reads the four plan kinds and falls back to other", () => {
    expect(kindOf([KIT.spec])).toBe("spec");
    expect(kindOf([KIT.epic])).toBe("epic");
    expect(kindOf([KIT.task])).toBe("task");
    expect(kindOf([KIT.docs])).toBe("docs");
    expect(kindOf([STATUS.draft])).toBe("other");
    expect(kindOf([])).toBe("other");
  });
});

describe("roleFromSessionName", () => {
  it("parses MR-scoped session names", () => {
    expect(roleFromSessionName("agency-8-55-reviewer")).toBe("reviewer");
    expect(roleFromSessionName("agency-8-push-documenter")).toBe("documenter");
  });

  it("returns empty for names it does not own", () => {
    expect(roleFromSessionName("agency-steward-2026-10-27")).toBe("");
    expect(roleFromSessionName("something-else")).toBe("");
  });
});

describe("classify", () => {
  it("puts blocked first and says the human is the only exit", () => {
    const item = classify(mr({ status: STATUS.blocked, rounds: 5 }));
    expect(item.bucket).toBe("needs");
    expect(item.severity).toBe(0);
    expect(item.reason).toContain("person's stop");
    expect(item.nextAction).toBe("Set next status");
  });

  it("does not describe blocked as budget spent", () => {
    // Agents cannot set or clear blocked any more; the label means a person
    // stopped the line, so the round budget is not the story.
    const item = classify(mr({ status: STATUS.blocked, rounds: null }));
    expect(item.reason).not.toContain("budget");
    expect(item.reason).not.toContain("null");
  });

  it("marks an open question as needing an answer", () => {
    const item = classify(mr({
      status: STATUS.readyForReview,
      question: true,
      session: { name: "agency-8-55-developer", role: "developer", status: "idle" },
    }));
    expect(item.bucket).toBe("needs");
    expect(item.severity).toBe(2);
    expect(item.reason).toContain("developer asked a question");
    expect(item.nextAction).toBe("Answer");
  });

  it("marks docs as needing a human even in review", () => {
    const item = classify(mr({ kind: "docs", status: STATUS.readyForReview }));
    expect(item.bucket).toBe("needs");
    expect(item.nextAction).toBe("Review");
  });

  it("marks deploy-approved as a stalled merge", () => {
    const item = classify(mr({ status: STATUS.deployApproved }));
    expect(item.bucket).toBe("needs");
    expect(item.nextAction).toBe("Merge");
  });

  it("puts a live session in flight and claims no action", () => {
    const item = classify(mr({
      status: STATUS.inProgress,
      session: { name: "agency-8-55-developer", role: "developer", status: "running" },
    }));
    expect(item.bucket).toBe("flight");
    expect(item.nextAction).toBe("");
    expect(item.reason).toContain("developer is running");
  });

  it("flags in-progress with no running turn as a stall", () => {
    const idle = classify(mr({
      status: STATUS.inProgress,
      session: { name: "agency-8-55-developer", role: "developer", status: "idle" },
    }));
    expect(idle.bucket).toBe("needs");
    expect(idle.reason).toContain("idle");
    expect(idle.nextAction).toBe("Restart session");

    const absent = classify(mr({ status: STATUS.inProgress, session: null }));
    expect(absent.bucket).toBe("needs");
    expect(absent.nextAction).toBe("Start session");
  });

  it("leaves changes-requested to the relay", () => {
    const item = classify(mr({ status: STATUS.changesRequested }));
    expect(item.bucket).toBe("quiet");
    expect(item.nextAction).toBe("");
  });

  it("does not let a live session outrank blocked", () => {
    const item = classify(mr({
      status: STATUS.blocked,
      rounds: 5,
      session: { name: "agency-8-55-reviewer", role: "reviewer", status: "running" },
    }));
    expect(item.bucket).toBe("needs");
  });
});

describe("buildInbox", () => {
  it("orders needs by severity then recent activity", () => {
    const inbox = buildInbox([
      mr({ iid: 1, status: STATUS.deployApproved }),
      mr({ iid: 2, status: STATUS.blocked, rounds: 5 }),
      mr({ iid: 3, status: STATUS.inProgress, session: null }),
      mr({ iid: 4, status: STATUS.draft }),
    ]);
    expect(inbox.needs.map((i) => i.iid)).toEqual([2, 1, 3]);
    expect(inbox.quiet.map((i) => i.iid)).toEqual([4]);
    expect(inbox.counts).toEqual({ needs: 3, flight: 0, quiet: 1, projects: 1 });
  });

  it("shows an open question in needs with the answer action", () => {
    const inbox = buildInbox([
      mr({ iid: 1, status: STATUS.readyForReview, question: true }),
      mr({ iid: 2, status: STATUS.readyForReview }),
    ]);
    expect(inbox.needs.map((i) => i.iid)).toEqual([1]);
    expect(inbox.needs[0].nextAction).toBe("Answer");
    expect(inbox.quiet.map((i) => i.iid)).toEqual([2]);
  });

  it("counts distinct projects", () => {
    const inbox = buildInbox([
      mr({ projectId: 8 }),
      mr({ projectId: 2, projectPath: "slopkit/rig" }),
      mr({ projectId: 8, iid: 56 }),
    ]);
    expect(inbox.counts.projects).toBe(2);
  });

  it("carries a chip tone and a human status label", () => {
    const inbox = buildInbox([mr({ status: STATUS.readyForReview })]);
    expect(inbox.quiet[0].tone).toBe("review");
    expect(inbox.quiet[0].statusText).toBe("ready-for-review");
  });
});

describe("statusTone", () => {
  it("maps every status to a tone", () => {
    expect(statusTone(STATUS.blocked)).toBe("blocked");
    expect(statusTone(STATUS.inProgress)).toBe("build");
    expect(statusTone(STATUS.testing)).toBe("ship");
    expect(statusTone("")).toBe("unknown");
  });
});
