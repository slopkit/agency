import { gitHubForge } from "../forge/github.ts";
import type { ToolStep } from "@flue/runtime";
import { describe, expect, it, vi } from "vitest";
import { STATUS } from "../gitlab/labels.ts";
import { ALL_AGENT_ROLES } from "../gitlab/labels.ts";
import { isToolAllowed, toolsAllowedForRole } from "./acl.ts";
import { createSetStatusTool, setStatusToolDescription } from "./set-status.ts";
import { createToolsForRole } from "./create-tools.ts";
import { createStartNoteLatch } from "./core/announce.ts";
import { InvalidTransitionError, type ToolContext } from "./types.ts";
import type { GitLabClient } from "../gitlab/client.ts";
import { gitLabForge } from "../forge/gitlab.ts";

const stepStub: ToolStep = {
  async do(_name, fn) {
    return await fn();
  },
};

function mockCtx(overrides: Partial<ToolContext> = {}): ToolContext {
  return {
    role: "developer",
    projectId: "1",
    mrIid: 42,
    forge: gitLabForge({} as GitLabClient),
    getCurrentLabels: () => Promise.resolve([STATUS.inProgress]),
    getLabelEvents: () => Promise.resolve([]),
    applyStatusChange: vi.fn(() => Promise.resolve()),
    ...overrides,
  };
}

describe("ACL", () => {
  it("does not give developer a free undraft tool name", () => {
    expect(toolsAllowedForRole("developer")).not.toContain(
      "mr.undraft" as never,
    );
    expect(isToolAllowed("developer", "mr.setStatus")).toBe(true);
  });

  it("allows scaffolder and planner git.pushBranch for plan/spec commits", () => {
    expect(isToolAllowed("scaffolder", "git.pushBranch")).toBe(true);
    expect(isToolAllowed("planner", "git.pushBranch")).toBe(true);
  });

  it("gives documenter comment, status, openDraft, push, and merge", () => {
    expect(isToolAllowed("documenter", "mr.comment")).toBe(true);
    expect(isToolAllowed("documenter", "mr.setStatus")).toBe(true);
    expect(isToolAllowed("documenter", "mr.openDraft")).toBe(true);
    expect(isToolAllowed("documenter", "git.pushBranch")).toBe(true);
    expect(isToolAllowed("documenter", "mr.merge")).toBe(true);
    expect(isToolAllowed("documenter", "spec.splitToPlans")).toBe(false);
  });

  it("gives developer and documenter mr.merge", () => {
    expect(isToolAllowed("developer", "mr.merge")).toBe(true);
    expect(isToolAllowed("documenter", "mr.merge")).toBe(true);
    expect(isToolAllowed("tester", "mr.merge")).toBe(false);
    expect(isToolAllowed("reviewer", "mr.merge")).toBe(false);
    expect(isToolAllowed("planner", "mr.merge")).toBe(false);
  });

  it("lets the tester push the Hunt Scenarios it writes", () => {
    expect(isToolAllowed("tester", "git.pushBranch")).toBe(true);
    expect(isToolAllowed("tester", "mr.comment")).toBe(true);
  });

  it("allows memory tools for all runtime roles", () => {
    for (
      const role of [
        "scaffolder",
        "planner",
        "developer",
        "reviewer",
        "tester",
        "documenter",
        "guardian",
        "janitor",
      ] as const
    ) {
      expect(isToolAllowed(role, "memory.read")).toBe(true);
      expect(isToolAllowed(role, "memory.write")).toBe(true);
      expect(isToolAllowed(role, "memory.grep")).toBe(true);
      expect(isToolAllowed(role, "memory.list")).toBe(true);
    }
  });
});

describe("mr.restartJob", () => {
  it("goes with mr.askHuman: every role that can ask can restart first", () => {
    for (const role of [...ALL_AGENT_ROLES, "steward", "operator", "indexer"] as const) {
      expect(isToolAllowed(role, "mr.restartJob"), role).toBe(
        isToolAllowed(role, "mr.askHuman"),
      );
    }
    expect(isToolAllowed("indexer", "mr.restartJob")).toBe(false);
  });

  it("is mounted in every MR role's session, as pr_restart_job on GitHub", () => {
    for (const role of ALL_AGENT_ROLES) {
      const names = createToolsForRole(role, mockCtx({ role })).map((t) => t.name);
      expect(names, role).toContain("mr_restart_job");
    }
    const github = createToolsForRole("developer", mockCtx({
      forge: gitHubForge({ repo: "acme/app", token: "t" }),
    })).map((t) => t.name);
    expect(github).toContain("pr_restart_job");
  });
});

describe("guardian acl", () => {
  it("grants merge/status/open/comment", () => {
    expect(isToolAllowed("guardian", "mr.merge")).toBe(true);
    expect(isToolAllowed("guardian", "mr.setStatus")).toBe(true);
    expect(isToolAllowed("guardian", "mr.openDraft")).toBe(true);
    expect(isToolAllowed("guardian", "mr.comment")).toBe(true);
    expect(isToolAllowed("guardian", "memory.write")).toBe(true);
  });
  it("denies implementation tools", () => {
    expect(isToolAllowed("guardian", "git.pushBranch")).toBe(false);
    expect(isToolAllowed("guardian", "spec.splitToPlans")).toBe(false);
    expect(isToolAllowed("guardian", "web.search")).toBe(false);
    expect(isToolAllowed("guardian", "session.transcripts")).toBe(false);
  });
});

describe("janitor acl", () => {
  it("grants the refactor lane tools", () => {
    expect(isToolAllowed("janitor", "mr.comment")).toBe(true);
    expect(isToolAllowed("janitor", "mr.setStatus")).toBe(true);
    expect(isToolAllowed("janitor", "mr.openDraft")).toBe(true);
    expect(isToolAllowed("janitor", "mr.updateDescription")).toBe(true);
    expect(isToolAllowed("janitor", "git.pushBranch")).toBe(true);
    expect(isToolAllowed("janitor", "mr.merge")).toBe(true);
    expect(isToolAllowed("janitor", "mr.askHuman")).toBe(true);
    expect(isToolAllowed("janitor", "memory.write")).toBe(true);
  });
  it("denies planning and transcript tools", () => {
    expect(isToolAllowed("janitor", "spec.splitToPlans")).toBe(false);
    expect(isToolAllowed("janitor", "mr.retype")).toBe(false);
    expect(isToolAllowed("janitor", "session.transcripts")).toBe(false);
    expect(isToolAllowed("janitor", "web.search")).toBe(false);
  });
});

describe("steward acl", () => {
  it("grants only the read/spec tools", () => {
    expect(isToolAllowed("steward", "mr.openDraft")).toBe(true);
    expect(isToolAllowed("steward", "session.transcripts")).toBe(true);
    expect(isToolAllowed("steward", "web.search")).toBe(true);
    expect(isToolAllowed("steward", "memory.write")).toBe(true);
  });
  it("denies MR mutations", () => {
    expect(isToolAllowed("steward", "mr.setStatus")).toBe(false);
    expect(isToolAllowed("steward", "mr.merge")).toBe(false);
    expect(isToolAllowed("steward", "mr.comment")).toBe(false);
    expect(isToolAllowed("steward", "git.pushBranch")).toBe(false);
  });
  it("does not get session.stop (operator-only, M4)", () => {
    expect(isToolAllowed("steward", "session.stop")).toBe(false);
    expect(isToolAllowed("reviewer", "session.stop")).toBe(false);
    expect(isToolAllowed("reviewer", "session.transcripts")).toBe(false);
  });
});

describe("operator acl", () => {
  const names = (tools: unknown[]) =>
    tools.map((t) => (t as { name: string }).name);

  it("is exactly the M1 list — nothing early, nothing missing", () => {
    expect(new Set(toolsAllowedForRole("operator"))).toEqual(new Set([
      "mr.comment",
      "mr.setStatus",
      "mr.openDraft",
      "mr.updateDescription",
      "mr.merge",
      "mr.askHuman",
      "mr.restartJob",
      "git.pushBranch",
      "spec.splitToPlans",
      "session.transcripts",
      "session.transcriptWindow",
      "session.transcriptOutput",
      "session.subscribe",
      "session.unsubscribe",
      "session.stop",
      "web.search",
      "memory.read",
      "memory.write",
      "memory.grep",
      "memory.list",
      "memory.projects",
      "memory.ask",
    ]));
  });

  it("grants session.stop (M4) now that it is delivered", () => {
    expect(toolsAllowedForRole("operator")).toContain("session.stop");
  });

  it("mounts mr_comment, mr_open_draft, git_push_branch, and the memory tools", () => {
    const tools = createToolsForRole("operator", mockCtx({ role: "operator" }));
    expect(names(tools)).toContain("mr_comment");
    expect(names(tools)).toContain("mr_open_draft");
    expect(names(tools)).toContain("git_push_branch");
    expect(names(tools)).toContain("memory_read");
    expect(names(tools)).not.toContain("mr_set_status");
  });
});

describe("createSetStatusTool", () => {
  it("does not offer tester a transition to approved (only from approved)", () => {
    const description = setStatusToolDescription("tester");
    expect(description).not.toMatch(new RegExp(`→ ${STATUS.approved}\\b`));
    expect(description).toContain(`${STATUS.approved} → ${STATUS.testing}`);
    expect(description).toContain(STATUS.deployApproved);
  });

  it("rejects tester transition to approved even if forced", async () => {
    const ctx = mockCtx({
      role: "tester",
      getCurrentLabels: () => Promise.resolve([STATUS.readyForReview]),
    });
    const tool = createSetStatusTool("tester", ctx);
    // Valibot should reject approved as input; if somehow passed, canTransition fails
    await expect(
      (tool as { run: (args: unknown) => Promise<unknown> }).run({
        data: { to: STATUS.approved },
        signal: new AbortController().signal,
        log: { info() {}, warn() {}, error() {} },
        toolCallId: "t1",
        step: stepStub,
      }),
    ).rejects.toBeInstanceOf(InvalidTransitionError);
  });

  it("applies undraft side effect once on developer → ready-for-review", async () => {
    const applyStatusChange = vi.fn(() => Promise.resolve());
    const ctx = mockCtx({
      role: "developer",
      getCurrentLabels: () => Promise.resolve([STATUS.inProgress]),
      applyStatusChange,
    });
    const tool = createSetStatusTool("developer", ctx);
    await (tool as { run: (args: unknown) => Promise<unknown> }).run({
      data: { to: STATUS.readyForReview },
      signal: new AbortController().signal,
      log: { info() {}, warn() {}, error() {} },
      toolCallId: "t1",
      step: stepStub,
    });
    expect(applyStatusChange).toHaveBeenCalledTimes(1);
    expect(applyStatusChange).toHaveBeenCalledWith({
      from: STATUS.inProgress,
      to: STATUS.readyForReview,
      sideEffects: ["undraft"],
    });
  });

  it("createToolsForRole(documenter) mounts comment, openDraft, push, merge", () => {
    const tools = createToolsForRole("documenter", mockCtx({ role: "documenter" }));
    const names = tools.map((t) => (t as { name: string }).name);
    expect(names).toContain("mr_comment");
    expect(names).toContain("mr_open_draft");
    expect(names).toContain("git_push_branch");
    expect(names).toContain("mr_merge");
    expect(names).toContain("mr_set_status");
    expect(names).not.toContain("spec_split_to_plans");
  });

  it("names the change tools pr_* on GitHub, in GitHub's words", () => {
    const tools = createToolsForRole("documenter", {
      ...mockCtx({ role: "documenter" }),
      forge: gitHubForge({ repo: "acme/app", token: "t" }),
    }) as unknown as Array<{ name: string; description: string }>;
    const names = tools.map((t) => t.name);
    expect(names).toContain("pr_comment");
    expect(names).toContain("pr_merge");
    expect(names).toContain("git_push_branch");
    expect(names.some((n) => n.startsWith("mr_"))).toBe(false);
    const comment = tools.find((t) => t.name === "pr_comment");
    expect(comment?.description).not.toMatch(/\bMR\b|merge request/);
  });

  it("mounts builtin memory tools on GitHub only once the org's memory repo exists", () => {
    const github = createToolsForRole("reviewer", {
      ...mockCtx({ role: "reviewer" }),
      forge: gitHubForge({ repo: "acme/app", token: "t" }),
    }, { env: {} });
    expect(github.map((t) => t.name).some((n) => n.startsWith("memory_"))).toBe(false);
    // The relay names the org once `<org>/agency-memory` exists.
    const withRepo = createToolsForRole("reviewer", {
      ...mockCtx({ role: "reviewer" }),
      forge: gitHubForge({ repo: "acme/app", token: "t" }),
    }, { env: { KIT_MEMORY_GROUP: "acme" } });
    expect(withRepo.map((t) => t.name)).toContain("memory_read");
    const gitlab = createToolsForRole("reviewer", mockCtx({ role: "reviewer" }), { env: {} });
    expect(gitlab.map((t) => t.name)).toContain("memory_read");
  });

  it("createToolsForRole(developer) has no separate undraft tool", () => {
    const tools = createToolsForRole("developer", mockCtx());
    const names = tools.map((t) => (t as { name: string }).name);
    expect(names).toContain("mr_set_status");
    expect(names).toContain("mr_merge");
    expect(names.some((n) => n.includes("undraft"))).toBe(false);
  });
});

describe("mr.announce", () => {
  it("is held by every role that posts comments and by neither lane that does not", () => {
    for (const role of ["scaffolder", "planner", "developer", "reviewer", "tester", "documenter", "guardian", "janitor"] as const) {
      expect(isToolAllowed(role, "mr.announce"), role).toBe(true);
    }
    // The steward replies through `glab` and the operator never inherits the
    // shared instruction block, so neither carries the start note.
    expect(isToolAllowed("steward", "mr.announce")).toBe(false);
    expect(isToolAllowed("operator", "mr.announce")).toBe(false);
  });

  it("mounts only with a turn latch", () => {
    const withLatch = createToolsForRole("developer", mockCtx(), {
      startNoteLatch: createStartNoteLatch(false, () => {}),
    }).map((t) => (t as { name: string }).name);
    expect(withLatch).toContain("mr_announce");

    const unwired = createToolsForRole("developer", mockCtx())
      .map((t) => (t as { name: string }).name);
    expect(unwired).not.toContain("mr_announce");
  });
});

describe("memory tools by backend", () => {
  const toolNames = (tools: unknown[]) => tools.map((t) => (t as { name: string }).name);

  it("mounts the built-in memory tools only when the mem service is not mounted", () => {
    const builtin = createToolsForRole("developer", mockCtx(), {
      env: {} as NodeJS.ProcessEnv,
    });
    expect(toolNames(builtin)).toContain("memory_read");
    const layer = createToolsForRole("developer", mockCtx(), {
      env: {
        KIT_MEMORY_BACKEND: "layer",
        MEM_MCP_URL: "http://127.0.0.1:7341/mcp",
      } as NodeJS.ProcessEnv,
    });
    expect(toolNames(layer).filter((n) => n.startsWith("memory_"))).toEqual([]);
    expect(toolNames(layer)).toContain("mr_comment");
  });

  it("keeps the built-in memory tools when the layer backend has no MEM_MCP_URL (no mem service to call)", () => {
    const tools = createToolsForRole("operator", mockCtx({ role: "operator" }), {
      env: { KIT_MEMORY_BACKEND: "layer" } as NodeJS.ProcessEnv,
    });
    expect(toolNames(tools)).toContain("memory_read");
  });

  it("gives the indexer one checked write tool in place of the raw write", () => {
    const builtin = createToolsForRole(
      "indexer",
      mockCtx({ role: "indexer", projectPath: "slopkit/agency" }),
      { env: {} as NodeJS.ProcessEnv },
    );
    expect(toolNames(builtin).filter((n) => n === "memory_write")).toHaveLength(1);
    const builtinWrite = builtin.find((t) => (t as { name: string }).name === "memory_write") as
      | { description: string }
      | undefined;
    expect(builtinWrite?.description).toContain("verify:");
    expect(toolNames(builtin)).toContain("memory_read");

    const layer = createToolsForRole(
      "indexer",
      mockCtx({ role: "indexer", projectPath: "slopkit/agency" }),
      {
        env: {
          KIT_MEMORY_BACKEND: "layer",
          MEM_MCP_URL: "http://127.0.0.1:7341/mcp",
        } as NodeJS.ProcessEnv,
      },
    );
    const layerNames = toolNames(layer);
    expect(layerNames).toContain("mcp__memory__write");
    expect(layerNames).not.toContain("memory_write");
    const layerWrite = layer.find(
      (t) => (t as { name: string }).name === "mcp__memory__write",
    ) as { description: string } | undefined;
    expect(layerWrite?.description).toContain("verify:");

    const steward = createToolsForRole("steward", mockCtx({ role: "steward" }), {
      env: {} as NodeJS.ProcessEnv,
    });
    const stewardWrite = steward.find(
      (t) => (t as { name: string }).name === "memory_write",
    ) as { description: string } | undefined;
    expect(stewardWrite?.description).not.toContain("verify:");
  });
});
