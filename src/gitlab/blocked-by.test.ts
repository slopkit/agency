import { describe, expect, it } from "vitest";
import { parseFrontmatter, serializeFrontmatter } from "../sync/frontmatter.ts";
import {
  blockerStateText,
  decideBlockedHandoff,
  newestWaitingSignature,
  parseBlockedBy,
  setBlockedBy,
  waitingCommentMarkdown,
  waitingSignatureOf,
  waitSignature,
  type BlockerState,
  type WaitDescription,
} from "./blocked-by.ts";

const REAL_HEADER = `---
title: A blocked task stays at draft and names its unmerged blockers
status: "status::draft"
kind: task
parent: steward-a-task-waits-for-its-blockers
spec: steward-a-task-waits-for-its-blockers
source_mr_iid: 446
split_from_mr_iid: 446
mr_iid: 468
---
# A blocked task stays at draft and names its unmerged blockers

**Outcome:** a task waits.
`;

function planWith(headerLine: string): string {
  return `---\ntitle: Demo\nkind: task\n${headerLine}\n---\n\nBody\n`;
}

function waitFor(
  blockedBy: ReturnType<typeof parseBlockedBy>,
  states: Record<number, BlockerState>,
): WaitDescription | null {
  const decision = decideBlockedHandoff(
    blockedBy,
    new Map(Object.entries(states).map(([k, v]) => [Number(k), v])),
  );
  return decision.kind === "wait" ? decision.wait : null;
}

describe("parseBlockedBy", () => {
  it("reads an absent or empty key as no blockers", () => {
    expect(parseBlockedBy("---\ntitle: Demo\n---\nBody\n")).toEqual({
      kind: "none",
    });
    expect(parseBlockedBy(planWith("blocked_by:"))).toEqual({ kind: "none" });
    expect(parseBlockedBy(planWith('blocked_by: ""'))).toEqual({ kind: "none" });
    expect(parseBlockedBy(planWith("blocked_by: ''"))).toEqual({ kind: "none" });
    expect(parseBlockedBy("# no frontmatter\n")).toEqual({ kind: "none" });
  });

  it("reads a single blocker and a comma list with optional whitespace and quotes", () => {
    expect(parseBlockedBy(planWith("blocked_by: 442"))).toEqual({
      kind: "list",
      mrIids: [442],
    });
    expect(parseBlockedBy(planWith("blocked_by: 442,443"))).toEqual({
      kind: "list",
      mrIids: [442, 443],
    });
    expect(parseBlockedBy(planWith("blocked_by:   442 , 443  "))).toEqual({
      kind: "list",
      mrIids: [442, 443],
    });
    expect(parseBlockedBy(planWith('blocked_by: "442,443"'))).toEqual({
      kind: "list",
      mrIids: [442, 443],
    });
    expect(parseBlockedBy(planWith("blocked_by: '442'"))).toEqual({
      kind: "list",
      mrIids: [442],
    });
  });

  it("collapses a repeated number to one blocker", () => {
    expect(parseBlockedBy(planWith("blocked_by: 442,442,443,442"))).toEqual({
      kind: "list",
      mrIids: [442, 443],
    });
  });

  it("refuses a present value that is not a positive comma list", () => {
    for (
      const line of [
        "blocked_by: 0",
        "blocked_by: -1",
        "blocked_by: abc",
        "blocked_by: 442,,443",
        "blocked_by: 442,",
        "blocked_by: ,442",
        "blocked_by: 442 443",
        'blocked_by: "442',
        "blocked_by: 442,0",
      ]
    ) {
      expect(parseBlockedBy(planWith(line)).kind, line).toBe("unparseable");
    }
  });

  it("refuses a YAML block list and a value continued on another line", () => {
    for (
      const header of [
        "blocked_by:\n  - 442",
        "blocked_by:\n- 442",
        "blocked_by:\n  - 442\n  - 443",
        "blocked_by: 442,\n  443",
        "blocked_by: 442,\n443",
      ]
    ) {
      expect(parseBlockedBy(`---\ntitle: Demo\n${header}\nkind: task\n---\nBody\n`).kind, header)
        .toBe("unparseable");
    }
  });

  it("refuses a repeated key declaration", () => {
    expect(parseBlockedBy(planWith("blocked_by: 442\nblocked_by: 443")).kind)
      .toBe("unparseable");
  });

  it("reads a real task plan header and leaves its other keys alone", () => {
    const withBlocked = setBlockedBy(REAL_HEADER, [442, 443]);
    expect(withBlocked).toContain("mr_iid: 468\nblocked_by: 442,443\n---\n");
    expect(withBlocked.replace("blocked_by: 442,443\n", "")).toBe(REAL_HEADER);
    expect(parseBlockedBy(withBlocked)).toEqual({
      kind: "list",
      mrIids: [442, 443],
    });
    const parsed = parseFrontmatter(withBlocked);
    expect(parsed.frontmatter).toMatchObject({
      status: "status::draft",
      kind: "task",
      parent: "steward-a-task-waits-for-its-blockers",
      spec: "steward-a-task-waits-for-its-blockers",
      source_mr_iid: 446,
      split_from_mr_iid: 446,
      mr_iid: 468,
    });
    const rewritten = serializeFrontmatter(
      { ...parsed.frontmatter, title: parsed.frontmatter.title },
      parsed.body,
    );
    expect(parseBlockedBy(rewritten)).toEqual({ kind: "list", mrIids: [442, 443] });
  });
});

describe("setBlockedBy", () => {
  it("adds, replaces and removes the key without touching other bytes", () => {
    const added = setBlockedBy(REAL_HEADER, [442, 443]);
    expect(added).toContain("blocked_by: 442,443");
    const replaced = setBlockedBy(added, [445]);
    expect(replaced).toContain("blocked_by: 445");
    expect(replaced).not.toContain("442,443");
    expect(replaced.replace("blocked_by: 445\n", "")).toBe(REAL_HEADER);
    const removed = setBlockedBy(replaced, []);
    expect(removed).toBe(REAL_HEADER);
  });

  it("replaces a block list instead of leaving its items behind", () => {
    const md = "---\ntitle: Demo\nblocked_by:\n  - 442\n  - 443\nkind: task\n---\nBody\n";
    const next = setBlockedBy(md, [445]);
    expect(next).toBe(
      "---\ntitle: Demo\nblocked_by: 445\nkind: task\n---\nBody\n",
    );
  });

  it("preserves CRLF line endings", () => {
    const md = "---\r\ntitle: Demo\r\n---\r\nBody\r\n";
    expect(setBlockedBy(md, [7])).toBe(
      "---\r\ntitle: Demo\r\nblocked_by: 7\r\n---\r\nBody\r\n",
    );
  });

  it("rejects a non-positive merge request number", () => {
    expect(() => setBlockedBy(REAL_HEADER, [0])).toThrow(/positive/);
  });
});

describe("decideBlockedHandoff", () => {
  it("moves when the list is absent, empty or all merged", () => {
    expect(
      decideBlockedHandoff({ kind: "none" }, new Map()).kind,
    ).toBe("move");
    expect(
      decideBlockedHandoff({ kind: "list", mrIids: [] }, new Map()).kind,
    ).toBe("move");
    expect(
      decideBlockedHandoff(
        { kind: "list", mrIids: [442, 443] },
        new Map([[442, "merged"], [443, "merged"]]),
      ).kind,
    ).toBe("move");
  });

  it("waits on every blocker that has not merged and names its state", () => {
    const wait = waitFor({ kind: "list", mrIids: [442, 443, 444, 445] }, {
      442: "merged",
      443: "open",
      444: "closed",
      445: "unreadable",
    });
    expect(wait).toEqual({
      reason: "blocked",
      blockers: [
        { mrIid: 443, state: "open" },
        { mrIid: 444, state: "closed" },
        { mrIid: 445, state: "unreadable" },
      ],
    });
    const comment = waitingCommentMarkdown(wait!);
    expect(comment).toContain("!443 — open");
    expect(comment).toContain("!444 — closed without merging");
    expect(comment).toContain("!445 — unreadable");
    expect(comment).not.toContain("!442");
    expect(comment).toContain("The task will be handed off once its blockers merge.");
    expect(comment).toContain("<!-- kit:blocked-by wait=blocked:443=open,444=closed,445=unreadable -->");
  });

  it("treats a missing reading as unreadable", () => {
    expect(waitFor({ kind: "list", mrIids: [442] }, {})).toEqual({
      reason: "blocked",
      blockers: [{ mrIid: 442, state: "unreadable" }],
    });
  });

  it("waits and reports an unparseable list as unreadable", () => {
    const wait = waitFor(
      { kind: "unparseable", detail: "blocked_by must be one line" },
      {},
    );
    expect(wait).toEqual({
      reason: "unreadable-list",
      detail: "blocked_by must be one line",
    });
    const comment = waitingCommentMarkdown(wait!);
    expect(comment).toContain("is unreadable");
    expect(comment).toContain("blocked_by: 442,443");
  });

  it("gives state names for people", () => {
    expect(blockerStateText("closed")).toBe("closed without merging");
    expect(blockerStateText("open")).toBe("open");
    expect(blockerStateText("unreadable")).toBe("unreadable");
  });
});

describe("waiting comment identity", () => {
  const wait: WaitDescription = {
    reason: "blocked",
    blockers: [{ mrIid: 442, state: "open" }],
  };
  const agentNote = waitingCommentMarkdown(wait) +
    `\n\n<!-- agency:role=planner -->`;

  it("changes when a blocker state changes", () => {
    expect(waitSignature(wait)).toBe("blocked:442=open");
    expect(
      waitSignature({
        reason: "blocked",
        blockers: [{ mrIid: 442, state: "closed" }],
      }),
    ).toBe("blocked:442=closed");
    expect(waitSignature({ reason: "unreadable-list", detail: "x" })).toBe(
      "unreadable-list",
    );
    expect(waitSignature({ reason: "unreadable-plan", detail: "x" })).toBe(
      "unreadable-plan",
    );
  });

  it("is recognised only on an agent note carrying the waiting mark", () => {
    expect(waitingSignatureOf(agentNote)).toBe("blocked:442=open");
    expect(
      waitingSignatureOf(
        waitingCommentMarkdown(wait) + `\n\n<!-- agency:role=scaffolder -->`,
      ),
    ).toBe("blocked:442=open");
    expect(waitingSignatureOf(waitingCommentMarkdown(wait))).toBeNull();
    expect(
      waitingSignatureOf(
        waitingCommentMarkdown(wait) + `\n\n<!-- agency:role=operator -->`,
      ),
    ).toBeNull();
    expect(
      waitingSignatureOf(
        "**planner** · plan summary\n\n<!-- agency:role=planner -->",
      ),
    ).toBeNull();
  });

  it("returns the newest waiting note's identity", () => {
    const older = `older\n\n${waitingCommentMarkdown(wait)}\n\n<!-- agency:role=planner -->`;
    const newer = `newer\n\n${
      waitingCommentMarkdown({
        reason: "blocked",
        blockers: [{ mrIid: 442, state: "closed" }],
      })
    }\n\n<!-- agency:role=janitor -->`;
    expect(
      newestWaitingSignature([
        { body: older },
        { body: "**planner** · announcement\n\n<!-- agency:role=planner -->" },
        { body: newer },
      ]),
    ).toBe("blocked:442=closed");
    expect(newestWaitingSignature([])).toBeNull();
  });
});
