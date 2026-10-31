import { describe, expect, it } from "vitest";
import {
  buildTask,
  conversationFrom,
  isAgentUsername,
  roleFromUsername,
} from "./task.ts";
import type { GitLabNote } from "../../src/gitlab/client.ts";
import { HUMAN, STATUS } from "../../src/gitlab/labels.ts";
import {
  MAX_REVIEW_TEST_ROUNDS,
  type LabelEvent,
} from "../../src/gitlab/mr-history.ts";

function note(partial: Partial<GitLabNote> = {}): GitLabNote {
  return {
    id: 1,
    body: "hello",
    system: false,
    created_at: "2026-10-30T10:00:00Z",
    author: { username: "wsosnowski", name: "Witold" },
    ...partial,
  };
}

describe("roleFromUsername", () => {
  it("reads the agency roles and leaves humans alone", () => {
    expect(roleFromUsername("kit-developer")).toBe("developer");
    expect(roleFromUsername("kit-reviewer")).toBe("reviewer");
    expect(roleFromUsername("wsosnowski")).toBe("");
    expect(roleFromUsername("")).toBe("");
    expect(roleFromUsername("kit-operator")).toBe("operator");
    expect(roleFromUsername("kitbot")).toBe("");
  });
});

describe("isAgentUsername", () => {
  it("only matches the kit- identities", () => {
    expect(isAgentUsername("kit-tester")).toBe(true);
    expect(isAgentUsername("kit_developer")).toBe(false);
    expect(isAgentUsername("kit-")).toBe(false);
  });
});

describe("conversationFrom", () => {
  it("marks system activity and agent notes", () => {
    const entries = conversationFrom([
      note({ id: 1, author: { username: "kit-developer", name: "Alice" } }),
      note({ id: 2, system: true, body: "changed the description" }),
      note({ id: 3, author: { username: "wsosnowski", name: "Witold" } }),
    ]);
    expect(entries.map((e) => e.kind)).toEqual(["note", "system", "note"]);
    expect(entries[0].agent).toBe(true);
    expect(entries[0].role).toBe("developer");
    expect(entries[1].agent).toBe(false);
    // GitLab records who acted; the line is quiet but still attributable.
    expect(entries[1].author).toBe("Witold");
    expect(entries[2].agent).toBe(false);
  });
});

function labelEvent(to: string, at: string): LabelEvent {
  return { action: "add", label: to, createdAt: at };
}

describe("buildTask", () => {
  const mr = {
    iid: 55,
    title: "Give the operator the tool surface",
    state: "opened",
    status: STATUS.blocked,
    webUrl: "https://gitlab.example/mr/55",
    sourceBranch: "plan/tool-surface",
    targetBranch: "main",
    draft: false,
  };

  it("carries the rounds ledger and the conversation counts", () => {
    const view = buildTask({
      projectId: 8,
      mr,
      notes: [
        note({ id: 1, author: { username: "kit-developer", name: "Alice" } }),
        note({ id: 2, author: { username: "kit-reviewer", name: "Doug" } }),
        note({ id: 3, system: true, body: "changed the description" }),
      ],
      labelEvents: [
        labelEvent(STATUS.readyForReview, "2026-10-20T10:00:00Z"),
        labelEvent(STATUS.changesRequested, "2026-10-20T11:00:00Z"),
        labelEvent(STATUS.readyForReview, "2026-10-21T10:00:00Z"),
      ],
      session: null,
    });
    // Read the constant: the budget is policy and moves (5 → 10 in the checks
    // epic); the view must follow it rather than a copy of yesterday's number.
    expect(view.roundBudget).toBe(MAX_REVIEW_TEST_ROUNDS);
    expect(view.rounds).toBe(3);
    expect(view.counts).toEqual({ notes: 2, system: 1, agents: 2 });
    expect(view.statusText).toBe("blocked");
    expect(view.tone).toBe("blocked");
    expect(view.kind).toBe("other");
  });

  it("offers approval until the human approves, and stops after", () => {
    const open = buildTask({
      projectId: 8,
      mr: { ...mr, labels: [STATUS.readyForReview] },
      notes: [],
      labelEvents: [],
      session: null,
    });
    expect(open.approved).toBe(false);
    expect(open.canApprove).toBe(true);
    expect(open.mergeGate.approved).toBe(false);

    const approved = buildTask({
      projectId: 8,
      mr: { ...mr, labels: [STATUS.readyForReview, HUMAN.approved] },
      notes: [],
      labelEvents: [],
      session: null,
    });
    expect(approved.approved).toBe(true);
    expect(approved.canApprove).toBe(false);
    expect(approved.mergeGate.approved).toBe(true);
  });

  it("never offers approval on a merged or closed MR", () => {
    const merged = buildTask({
      projectId: 8,
      mr: { ...mr, state: "merged", labels: [STATUS.deployApproved] },
      notes: [],
      labelEvents: [],
      session: null,
    });
    expect(merged.canApprove).toBe(false);
  });

  it("reads a merged MR as merged, not as its last label", () => {
    const view = buildTask({
      projectId: 8,
      mr: { ...mr, state: "merged", status: STATUS.deployApproved },
      notes: [],
      labelEvents: [],
      session: null,
    });
    expect(view.statusText).toBe("merged");
    expect(view.tone).toBe("done");
  });

  it("keeps the branch facts the reply needs", () => {
    const view = buildTask({
      projectId: 8,
      mr,
      notes: [],
      labelEvents: [],
      session: null,
    });
    expect(view.branch).toBe("plan/tool-surface");
    expect(view.targetBranch).toBe("main");
    expect(view.draft).toBe(false);
  });
});
