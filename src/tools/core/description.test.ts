import { describe, expect, it, vi } from "vitest";
import type { ToolStep } from "@flue/runtime";
import { KIT } from "../../gitlab/labels.ts";
import type { ToolContext } from "../types.ts";
import {
  bodyWithoutOwnedBlocks,
  carryOwnedBlocks,
  mergeSessionLine,
  replaceBlock,
  updateDescription,
} from "./description.ts";
import type { GitLabClient } from "../../gitlab/client.ts";
import { GitLabForge, gitLabForge } from "../../forge/gitlab.ts";

const stepStub: ToolStep = {
  async do(_name, fn) {
    return await fn();
  },
};

const PLAN = [
  "**Outcome:** the guard reports elapsed seconds.",
  "",
  "## Problem",
  "",
  "Neither line carries a clock.",
  "",
  "## What changes",
  "",
  "- The success line gains the elapsed seconds.",
  "",
  "## Acceptance criteria",
  "",
  "- A first-attempt success reads `(0s)`.",
].join("\n");

const EXECUTION = [
  "## What was built",
  "",
  "One timestamp before the loop.",
  "",
  "## Proof",
  "",
  "- `node --test scripts/assert-steward-page.test.ts` passed.",
].join("\n");

function ctx(
  description: string,
  labels: string[] = [KIT.task],
  role: ToolContext["role"] = "planner",
  opts: { sessionMrIid?: number; author?: string } = {},
) {
  const updateMergeRequest = vi.fn(
    async (_iid: number, _body: Record<string, unknown>) => ({}),
  );
  const author = opts.author ?? "bot-planner";
  const gitlab = {
    getMergeRequest: vi.fn(async (iid: number) => ({
      id: iid,
      iid,
      state: "opened",
      title: "Draft: x",
      description,
      author: { username: author },
      labels,
      source_branch: "plan/x",
      target_branch: "main",
      has_conflicts: false,
    })),
    updateMergeRequest,
  };
  return {
    updateMergeRequest,
    context: {
      role,
      projectId: "1",
      mrIid: opts.sessionMrIid ?? 3,
      forge: gitLabForge(gitlab as unknown as GitLabClient),
      getCurrentLabels: async () => labels,
      getLabelEvents: async () => [],
      applyStatusChange: async () => undefined,
    } as ToolContext,
  };
}

function written(update: ReturnType<typeof ctx>["updateMergeRequest"]): string {
  return String(update.mock.calls[0]?.[1]?.description ?? "");
}

describe("replaceBlock", () => {
  it("writes the planning block into an empty description", () => {
    expect(replaceBlock("", "plan", PLAN)).toBe(
      `<!-- kit:plan -->\n\n${PLAN}\n\n<!-- /kit:plan -->`,
    );
  });

  it("replaces its own block and leaves the other block alone", () => {
    const description = [
      "<!-- kit:plan -->",
      "",
      PLAN,
      "",
      "<!-- /kit:plan -->",
      "",
      "<!-- kit:execution -->",
      "",
      EXECUTION,
      "",
      "<!-- /kit:execution -->",
    ].join("\n");
    const next = replaceBlock(description, "execution", "## What was built\n\n## Proof");
    expect(next).toContain(PLAN);
    expect(next).toContain("<!-- kit:execution -->\n\n## What was built");
    expect(next).not.toContain(EXECUTION);
  });

  it("preserves a human preamble between blocks", () => {
    const described = `Human note.\n\n<!-- kit:plan -->\n\n${PLAN}\n\n<!-- /kit:plan -->\n\nAfter.`;
    const next = replaceBlock(described, "execution", EXECUTION);
    expect(next.startsWith("Human note.")).toBe(true);
    expect(next).toContain("After.");
    expect(next).toContain("<!-- kit:execution -->");
  });
});

const SESSION_LINE =
  "- developer · `agency-102-203-developer` · [open session](https://rig.example/sessions/agency-102-203-developer)";
const REVIEWER_LINE =
  "- reviewer · `agency-102-203-reviewer` · [open session](https://rig.example/sessions/agency-102-203-reviewer)";

function withSessionBlock(lines: string[]): string {
  return `<!-- kit:sessions -->\n\n**Agent sessions**\n\n${
    lines.join("\n")
  }\n\n<!-- /kit:sessions -->`;
}

describe("mergeSessionLine", () => {
  it("appends the block to a description that has none", () => {
    const merged = mergeSessionLine("Human note.", SESSION_LINE);
    expect(merged.startsWith("Human note.")).toBe(true);
    expect(merged.endsWith("<!-- /kit:sessions -->")).toBe(true);
    expect(merged).toContain(SESSION_LINE);
  });

  it("leaves a description byte-identical when the line is already there", () => {
    const description = withSessionBlock([REVIEWER_LINE, SESSION_LINE]);
    expect(mergeSessionLine(description, SESSION_LINE)).toBe(description);
  });

  it("keeps one line for a session dispatched three times", () => {
    let description = "";
    for (let i = 0; i < 3; i++) {
      description = mergeSessionLine(description, SESSION_LINE);
    }
    const lines = description.split("\n").filter((line) =>
      line.startsWith("- ")
    );
    expect(lines).toEqual([SESSION_LINE]);
  });

  it("updates a line in place and keeps a neighbour's first-seen order", () => {
    const description = withSessionBlock([SESSION_LINE, REVIEWER_LINE]);
    const stale = "- developer · `agency-102-203-developer`";
    const merged = mergeSessionLine(
      withSessionBlock([stale, REVIEWER_LINE]),
      SESSION_LINE,
    );
    expect(merged.split("\n").filter((line) => line.startsWith("- "))).toEqual([
      SESSION_LINE,
      REVIEWER_LINE,
    ]);
    // A role the write did not produce keeps its line.
    expect(mergeSessionLine(description, SESSION_LINE)).toBe(description);
  });

  it("keeps a line it cannot parse", () => {
    const handwritten = "- someone's manual session (not ours)";
    const merged = mergeSessionLine(
      withSessionBlock([handwritten]),
      SESSION_LINE,
    );
    expect(merged).toContain(handwritten);
    expect(merged).toContain(SESSION_LINE);
  });

  it("replaces the block in place and leaves the plan block alone", () => {
    const described = [
      "<!-- kit:plan -->",
      "",
      PLAN,
      "",
      "<!-- /kit:plan -->",
      "",
      withSessionBlock([REVIEWER_LINE]),
      "",
      "Trailing human text.",
    ].join("\n");
    const merged = mergeSessionLine(described, SESSION_LINE);
    expect(merged).toContain(PLAN);
    expect(merged).toContain("Trailing human text.");
    expect(merged).toContain(SESSION_LINE);
    expect(merged).toContain(REVIEWER_LINE);
  });
});

describe("bodyWithoutOwnedBlocks", () => {
  it("returns the authored body when the description carries every block", () => {
    const described = [
      "Plan body.",
      "",
      `<!-- kit:plan -->\n\n${PLAN}\n\n<!-- /kit:plan -->`,
      "",
      `<!-- kit:execution -->\n\n${EXECUTION}\n\n<!-- /kit:execution -->`,
      "",
      withSessionBlock([SESSION_LINE]),
    ].join("\n");
    expect(bodyWithoutOwnedBlocks(described)).toBe("Plan body.");
  });

  it("is the description itself when it owns nothing", () => {
    expect(bodyWithoutOwnedBlocks("Plain body.")).toBe("Plain body.");
  });
});

describe("carryOwnedBlocks", () => {
  it("keeps the blocks a whole-document write would erase", () => {
    const described = [
      "Old body.",
      "",
      `<!-- kit:plan -->\n\n${PLAN}\n\n<!-- /kit:plan -->`,
      "",
      withSessionBlock([SESSION_LINE]),
    ].join("\n");
    const next = carryOwnedBlocks("New body.", described);
    expect(next.startsWith("New body.")).toBe(true);
    expect(next).toContain(PLAN);
    expect(next).toContain(SESSION_LINE);
    expect(next).not.toContain("Old body.");
  });

  it("does not duplicate a block the body already carries", () => {
    const body = `Body.\n\n${withSessionBlock([SESSION_LINE])}`;
    expect(carryOwnedBlocks(body, body)).toBe(body);
  });

  it("is a no-op when the source is null", () => {
    expect(carryOwnedBlocks("Body.", null)).toBe("Body.");
    expect(carryOwnedBlocks("Body.", undefined)).toBe("Body.");
  });
});

describe("a marker quoted in prose", () => {
  const PROSE =
    "The description gains a `<!-- kit:sessions -->` block; the relay merges a line into it.";
  const QUOTED_EXECUTION = [
    "<!-- kit:execution -->",
    "",
    PROSE,
    "",
    "<!-- /kit:execution -->",
  ].join("\n");

  function sessionLineBlock(description: string): string[] {
    return description.split("\n").filter((line) => line.startsWith("- "));
  }

  it("appends the real block beside the quotation", () => {
    const merged = mergeSessionLine(QUOTED_EXECUTION, SESSION_LINE);
    expect(merged).toContain(PROSE);
    expect(merged).toContain("<!-- kit:sessions -->");
    expect(merged.trimEnd().endsWith("<!-- /kit:sessions -->")).toBe(true);
  });

  it("keeps the prose through two changing dispatches", () => {
    const first = mergeSessionLine(QUOTED_EXECUTION, SESSION_LINE);
    const second = mergeSessionLine(first, REVIEWER_LINE);
    const updated = "- developer · `agency-102-203-developer` · [open session](https://other.example/sessions/agency-102-203-developer)";
    const third = mergeSessionLine(second, updated);

    expect(third).toContain(PROSE);
    expect(third).toContain("<!-- /kit:execution -->");
    // The block itself is intact: one line per session, in first-seen order.
    expect(sessionLineBlock(third)).toEqual([updated, REVIEWER_LINE]);
    expect(third).toContain("<!-- kit:sessions -->");
  });

  it("keeps a quoted pair of markers out of the strip", () => {
    const body =
      "The plan block opens with `<!-- kit:plan -->` and closes with `<!-- /kit:plan -->`.";
    expect(bodyWithoutOwnedBlocks(body)).toBe(body);
    expect(carryOwnedBlocks("New body.", body)).toBe("New body.");
  });

  it("reports the authored body when a real block sits beside a quotation", () => {
    const described = [
      "Authored body.",
      "",
      `<!-- kit:execution -->\n\n${PROSE}\n\n<!-- /kit:execution -->`,
      "",
      withSessionBlock([SESSION_LINE]),
    ].join("\n");
    expect(bodyWithoutOwnedBlocks(described)).toBe("Authored body.");
  });

  it("does not splice the prose when a block is written beside it", () => {
    const quoted = [
      "Prose mentions `<!-- kit:plan -->` and `<!-- /kit:plan -->` inline.",
      "",
      "More prose.",
    ].join("\n");
    const next = replaceBlock(quoted, "execution", EXECUTION);
    expect(next).toContain(
      "Prose mentions `<!-- kit:plan -->` and `<!-- /kit:plan -->` inline.",
    );
    expect(next).toContain("More prose.");
    expect(next).toContain(EXECUTION);
    expect(next).not.toContain("<!-- kit:execution -->\n\nMore prose.");
  });
});

describe("a marker inside a fenced code span", () => {
  // A plan that documents the format: a complete pair inside one fence.
  const FENCED_PAIR_PLAN = [
    "**Outcome:** the format is written down once.",
    "",
    "## Problem",
    "",
    "The markers were undocumented.",
    "",
    "## What changes",
    "",
    "Write it down:",
    "",
    "```markdown",
    "<!-- kit:plan -->",
    "the block body",
    "<!-- /kit:plan -->",
    "```",
    "",
    "## Acceptance criteria",
    "",
    "- The format appears once.",
  ].join("\n");

  function occurrences(haystack: string, needle: string): number {
    return haystack.split(needle).length - 1;
  }

  it("does not let a fenced pair corrupt the block that contains it", () => {
    const first = replaceBlock("", "plan", FENCED_PAIR_PLAN);
    // The real block's own markers plus the two fenced ones.
    expect(occurrences(first, "<!-- kit:plan -->")).toBe(2);
    expect(occurrences(first, "<!-- /kit:plan -->")).toBe(2);

    const second = replaceBlock(first, "plan", FENCED_PAIR_PLAN);
    expect(second).toBe(first);
    expect(occurrences(second, "<!-- kit:plan -->")).toBe(2);
    expect(occurrences(second, "<!-- /kit:plan -->")).toBe(2);
    expect(second).toContain("```markdown\n<!-- kit:plan -->");
    expect(second.trimEnd().endsWith("<!-- /kit:plan -->")).toBe(true);
  });

  it("keeps a fenced pair intact when the plan text changes", () => {
    const first = replaceBlock("", "plan", FENCED_PAIR_PLAN);
    const next = replaceBlock(
      first,
      "plan",
      FENCED_PAIR_PLAN.replace("The format appears once.", "The format appears once per plan."),
    );
    expect(next).toContain("```markdown\n<!-- kit:plan -->\n");
    expect(next).toContain("- The format appears once per plan.");
    expect(occurrences(next, "<!-- /kit:plan -->")).toBe(2);
    expect(next).toContain("## What changes");
    expect(next.match(/## Acceptance criteria/g)).toHaveLength(1);
  });

  it("does not swallow the text after a fence that holds only the opener", () => {
    const described = [
      "Authored body.",
      "",
      "The format opens with:",
      "",
      "```markdown",
      "<!-- kit:plan -->",
      "```",
      "",
      "and that is all the reader needs.",
    ].join("\n");
    const withBlock = replaceBlock(described, "plan", PLAN);
    const rewritten = replaceBlock(withBlock, "plan", PLAN);

    expect(rewritten).toContain("Authored body.");
    expect(rewritten).toContain("```markdown\n<!-- kit:plan -->\n```");
    expect(rewritten).toContain("and that is all the reader needs.");
    expect(rewritten.match(/## Acceptance criteria/g)).toHaveLength(1);
  });

  it("reports the authored body when only a fence holds the opener", () => {
    const described = [
      "Authored body.",
      "",
      "```markdown",
      "<!-- kit:plan -->",
      "```",
      "",
      "and that is all the reader needs.",
    ].join("\n");
    expect(bodyWithoutOwnedBlocks(described)).toBe(described);
  });

  it("does not read a fenced sessions pair as the index", () => {
    const described = [
      "Prose shows the format:",
      "",
      "~~~markdown",
      "<!-- kit:sessions -->",
      "- developer · `agency-1-2-developer`",
      "<!-- /kit:sessions -->",
      "~~~",
    ].join("\n");
    const merged = mergeSessionLine(described, SESSION_LINE);
    expect(merged).toContain("~~~markdown");
    expect(merged).toContain("<!-- /kit:sessions -->\n~~~");
    // The fenced example stays a example; the real block is appended below it.
    expect(merged.split("\n").filter((line) => line.startsWith("- "))).toEqual([
      "- developer · `agency-1-2-developer`",
      SESSION_LINE,
    ]);
  });
});

describe("updateDescription", () => {
  it("writes the planning block and commits the description", async () => {
    const { context, updateMergeRequest } = ctx("");
    const out = await updateDescription(
      context,
      { section: "plan", markdown: PLAN },
      stepStub,
    );
    expect(out).toMatchObject({ updated: true, section: "plan" });
    expect(written(updateMergeRequest)).toContain("<!-- kit:plan -->");
    expect(written(updateMergeRequest)).toContain("## Acceptance criteria");
  });

  it("is idempotent for the same markdown", async () => {
    const first = replaceBlock("", "plan", PLAN);
    expect(replaceBlock(first, "plan", PLAN)).toBe(first);
  });

  it("allows an empty execution block for a spec or epic", async () => {
    const { context, updateMergeRequest } = ctx("", [KIT.epic], "developer");
    const out = await updateDescription(
      context,
      { section: "execution", markdown: "" },
      stepStub,
    );
    expect(out.updated).toBe(true);
    expect(written(updateMergeRequest)).toBe(
      "<!-- kit:execution -->\n<!-- /kit:execution -->",
    );
  });

  it("refuses a plan write from the developer", async () => {
    const { context, updateMergeRequest } = ctx("", [KIT.task], "developer");
    await expect(
      updateDescription(context, { section: "plan", markdown: PLAN }, stepStub),
    ).rejects.toThrow(
      /written by scaffolder, planner, guardian, janitor, steward, operator/,
    );
    expect(updateMergeRequest).not.toHaveBeenCalled();
  });

  it("refuses an execution write from the planner", async () => {
    const { context } = ctx("");
    await expect(
      updateDescription(
        context,
        { section: "execution", markdown: EXECUTION },
        stepStub,
      ),
    ).rejects.toThrow(/this session is planner/);
  });

  it("names the missing heading instead of writing a half section", async () => {
    const { context, updateMergeRequest } = ctx("");
    await expect(
      updateDescription(
        context,
        { section: "plan", markdown: "**Outcome:** x\n\n## Problem\n\nBody." },
        stepStub,
      ),
    ).rejects.toThrow(/missing ## What changes, ## Acceptance criteria/);
    expect(updateMergeRequest).not.toHaveBeenCalled();
  });

  it("requires the docs sections on a docs MR", async () => {
    const { context } = ctx("", [KIT.docs], "documenter");
    await expect(
      updateDescription(
        context,
        { section: "body", markdown: "Docs changed." },
        stepStub,
      ),
    ).rejects.toThrow(/missing ## What was documented, ## What was not documented/);
  });

  it("refuses a sectioned write on a docs MR", async () => {
    const { context } = ctx("", [KIT.docs], "scaffolder");
    await expect(
      updateDescription(context, { section: "plan", markdown: PLAN }, stepStub),
    ).rejects.toThrow(/kit::docs MR; pass section "body"/);
  });

  it("refuses a full-body write on a task MR", async () => {
    const { context } = ctx("", [KIT.task], "documenter");
    await expect(
      updateDescription(
        context,
        { section: "body", markdown: "## What was documented\n\nx" },
        stepStub,
      ),
    ).rejects.toThrow(/section "body" is for kit::docs MRs/);
  });

  it("refuses a role whose ACL row lacks the tool", async () => {
    const { context } = ctx("", [KIT.task], "reviewer");
    await expect(
      updateDescription(context, { section: "plan", markdown: PLAN }, stepStub),
    ).rejects.toThrow(/not allowed for role reviewer/);
  });
});

describe("updateDescription and the session index", () => {
  it("leaves the relay's block alone on a plan write", async () => {
    const described = `${withSessionBlock([SESSION_LINE])}\n`;
    const { context, updateMergeRequest } = ctx(described);
    await updateDescription(context, { section: "plan", markdown: PLAN }, stepStub);
    expect(written(updateMergeRequest)).toContain(SESSION_LINE);
    expect(written(updateMergeRequest)).toContain("<!-- kit:plan -->");
  });

  it("leaves it alone on an execution write", async () => {
    const described = `<!-- kit:plan -->\n\n${PLAN}\n\n<!-- /kit:plan -->\n\n${
      withSessionBlock([SESSION_LINE])
    }`;
    const { context, updateMergeRequest } = ctx(described, [KIT.task], "developer");
    await updateDescription(
      context,
      { section: "execution", markdown: EXECUTION },
      stepStub,
    );
    expect(written(updateMergeRequest)).toContain(SESSION_LINE);
    expect(written(updateMergeRequest)).toContain(EXECUTION);
  });

  it("carries it through a docs MR's whole-body write", async () => {
    const described = `${withSessionBlock([SESSION_LINE])}\n`;
    const { context, updateMergeRequest } = ctx(described, [KIT.docs], "documenter", {
      author: "bot-documenter",
    });
    await updateDescription(
      context,
      {
        section: "body",
        markdown: "## What was documented\n\nx\n\n## What was not documented\n\ny",
      },
      stepStub,
    );
    expect(written(updateMergeRequest)).toContain(SESSION_LINE);
    expect(written(updateMergeRequest)).toContain("## What was documented");
  });
});

describe("updateDescription named MR", () => {
  it("writes the MR a session with no context names", async () => {
    const { context, updateMergeRequest } = ctx("", [KIT.task], "steward", {
      sessionMrIid: 0,
      author: "bot-steward",
    });
    const out = await updateDescription(
      context,
      { section: "plan", markdown: PLAN, mrIid: 180 },
      stepStub,
    );
    expect(out.updated).toBe(true);
    expect((context.forge as GitLabForge).client.getMergeRequest).toHaveBeenCalledWith(180);
    expect(updateMergeRequest.mock.calls[0]?.[0]).toBe(180);
    expect(written(updateMergeRequest)).toContain("<!-- kit:plan -->");
  });

  it("refuses an MR another identity opened, naming both", async () => {
    const { context, updateMergeRequest } = ctx("", [KIT.task], "steward", {
      sessionMrIid: 0,
      author: "bot-guardian",
    });
    await expect(
      updateDescription(
        context,
        { section: "plan", markdown: PLAN, mrIid: 180 },
        stepStub,
      ),
    ).rejects.toThrow(/opened by @bot-guardian; this session is bot-steward/);
    expect(updateMergeRequest).not.toHaveBeenCalled();
  });

  it("lets the guardian write the kit::spec MR it opened", async () => {
    const { context, updateMergeRequest } = ctx("", [KIT.spec], "guardian", {
      sessionMrIid: 0,
      author: "bot-guardian",
    });
    const out = await updateDescription(
      context,
      { section: "plan", markdown: PLAN, mrIid: 200 },
      stepStub,
    );
    expect(out.updated).toBe(true);
    expect(updateMergeRequest).toHaveBeenCalledTimes(1);
  });

  it("still refuses a section this role does not own", async () => {
    const { context, updateMergeRequest } = ctx("", [KIT.task], "developer", {
      sessionMrIid: 0,
      author: "bot-developer",
    });
    await expect(
      updateDescription(
        context,
        { section: "plan", markdown: PLAN, mrIid: 9 },
        stepStub,
      ),
    ).rejects.toThrow(/section "plan" is written by/);
    expect(updateMergeRequest).not.toHaveBeenCalled();
  });

  it("asks for an iid when the session has neither", async () => {
    const { context } = ctx("", [KIT.task], "steward", { sessionMrIid: 0 });
    await expect(
      updateDescription(context, { section: "plan", markdown: PLAN }, stepStub),
    ).rejects.toThrow(/pass mrIid/);
  });
});
