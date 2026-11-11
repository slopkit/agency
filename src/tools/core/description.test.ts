import { describe, expect, it, vi } from "vitest";
import type { ToolStep } from "@flue/runtime";
import { KIT } from "../../gitlab/labels.ts";
import type { ToolContext } from "../types.ts";
import {
  replaceBlock,
  updateDescription,
} from "./description.ts";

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
  const author = opts.author ?? "kit-planner";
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
      gitlab: gitlab as unknown as ToolContext["gitlab"],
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

describe("updateDescription named MR", () => {
  it("writes the MR a session with no context names", async () => {
    const { context, updateMergeRequest } = ctx("", [KIT.task], "steward", {
      sessionMrIid: 0,
      author: "kit-steward",
    });
    const out = await updateDescription(
      context,
      { section: "plan", markdown: PLAN, mrIid: 180 },
      stepStub,
    );
    expect(out.updated).toBe(true);
    expect(context.gitlab.getMergeRequest).toHaveBeenCalledWith(180);
    expect(updateMergeRequest.mock.calls[0]?.[0]).toBe(180);
    expect(written(updateMergeRequest)).toContain("<!-- kit:plan -->");
  });

  it("refuses an MR another identity opened, naming both", async () => {
    const { context, updateMergeRequest } = ctx("", [KIT.task], "steward", {
      sessionMrIid: 0,
      author: "kit-guardian",
    });
    await expect(
      updateDescription(
        context,
        { section: "plan", markdown: PLAN, mrIid: 180 },
        stepStub,
      ),
    ).rejects.toThrow(/opened by @kit-guardian; this session is kit-steward/);
    expect(updateMergeRequest).not.toHaveBeenCalled();
  });

  it("lets the guardian write the kit::spec MR it opened", async () => {
    const { context, updateMergeRequest } = ctx("", [KIT.spec], "guardian", {
      sessionMrIid: 0,
      author: "kit-guardian",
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
      author: "kit-developer",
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
