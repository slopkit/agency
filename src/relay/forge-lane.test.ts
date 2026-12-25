import { describe, expect, it } from "vitest";
import { LABEL_CATALOG } from "../gitlab/labels.ts";
import type { Change, CommitInput, Issue, NewChange } from "../forge/types.ts";
import {
  closeLaneIssue,
  issueOfLaneBranch,
  createLabelWakeGate,
  ensureLabelCatalog,
  isEnrolled,
  issueLaneFor,
  openLaneFromIssue,
  summonLaneLabels,
} from "./forge-lane.ts";

describe("createLabelWakeGate", () => {
  it("admits one wake per change and lane-label state inside the window", () => {
    let now = 0;
    const gate = createLabelWakeGate({ windowMs: 1000, now: () => now });
    expect(gate.admit("55:7", ["kit::task", "status::approved"])).toBe(true);
    // The same state in another order, with an unrelated label: the same wake.
    expect(gate.admit("55:7", ["bug", "status::approved", "kit::task"])).toBe(false);
    // Another change, or another state, is its own wake.
    expect(gate.admit("55:8", ["kit::task", "status::approved"])).toBe(true);
    expect(gate.admit("55:7", ["kit::task", "status::testing"])).toBe(true);
    now = 1000;
    expect(gate.admit("55:7", ["kit::task", "status::approved"])).toBe(true);
  });
});

describe("ensureLabelCatalog", () => {
  it("writes every label of the catalog", async () => {
    const written: string[] = [];
    const result = await ensureLabelCatalog({
      upsertLabel: async (label) => {
        written.push(label.name);
        return written.length % 2 ? "created" : "updated";
      },
    });
    expect(written).toEqual(LABEL_CATALOG.map((l) => l.name));
    expect(result.created + result.updated).toBe(LABEL_CATALOG.length);
  });
});

describe("isEnrolled", () => {
  it("reads either config file on the ref", async () => {
    const files = new Map([[".slopkit/config.mjs@main", "export default {}"]]);
    const forge = { getFile: async (path: string, ref: string) => files.get(`${path}@${ref}`) ?? null };
    expect(await isEnrolled(forge, "main")).toBe(true);
    expect(await isEnrolled(forge, "other")).toBe(false);
  });
});

describe("issueLaneFor", () => {
  it("maps the lane roles and refuses the others", () => {
    expect(issueLaneFor("scaffolder", 4)).toMatchObject({
      kind: "spec",
      labels: ["kit::spec", "status::draft"],
      branch: "spec/issue-4",
      path: ".slopkit/specs/issue-4/SPEC.md",
    });
    expect(issueLaneFor("planner", 4)).toMatchObject({
      kind: "task",
      labels: ["kit::task", "status::draft"],
    });
    expect(issueLaneFor("developer", 4)).toMatchObject({
      kind: "task",
      labels: ["kit::task", "status::ready"],
      path: ".slopkit/plans/tasks/issue-4/plan.md",
    });
    expect(issueLaneFor("reviewer", 4)).toBeNull();
  });
});

function fakeForge(opts: { issue?: Partial<Issue>; open?: Change[] } = {}) {
  const notes: Array<{ number: number; body: string }> = [];
  const commits: CommitInput[] = [];
  const branches: string[] = [];
  const created: NewChange[] = [];
  const forge = {
    kind: "github" as const,
    getIssue: async (number: number): Promise<Issue> => ({
      number,
      title: "Fold accented letters",
      description: "slugify drops them.",
      state: "open",
      url: `https://github.com/acme/app/issues/${number}`,
      ...opts.issue,
    }),
    addIssueNote: async (number: number, body: string) => {
      notes.push({ number, body });
      return { id: 1 };
    },
    listChangesBySourceBranch: async () => opts.open ?? [],
    createBranch: async (branch: string) => {
      branches.push(branch);
    },
    getFile: async () => null,
    commitFiles: async (input: CommitInput) => {
      commits.push(input);
    },
    createChange: async (input: NewChange): Promise<Change> => {
      created.push(input);
      return {
        number: 12,
        id: 1200,
        title: input.title,
        state: "open",
        labels: input.labels ?? [],
        sourceBranch: input.sourceBranch,
        targetBranch: input.targetBranch,
        url: "https://github.com/acme/app/pull/12",
      } as Change;
    },
  };
  return { forge, notes, commits, branches, created };
}

describe("openLaneFromIssue", () => {
  it("opens a ready task for the developer, linked both ways", async () => {
    const { forge, notes, commits, branches, created } = fakeForge();
    const outcome = await openLaneFromIssue(forge, {
      issueNumber: 3,
      role: "developer",
      defaultBranch: "main",
      actor: "alice",
    });
    expect(outcome).toEqual({
      action: "opened",
      number: 12,
      url: "https://github.com/acme/app/pull/12",
      kind: "task",
    });
    expect(branches).toEqual(["plan/issue-3"]);
    expect(created[0]).toMatchObject({
      sourceBranch: "plan/issue-3",
      targetBranch: "main",
      title: "Fold accented letters",
      labels: ["kit::task", "status::ready"],
      draft: true,
    });
    expect(created[0]?.description).toContain("Closes #3.");
    expect(created[0]?.description).toContain("slugify drops them.");
    // The plan file is committed, then linked to its change.
    expect(commits.map((c) => c.actions[0]?.filePath)).toEqual([
      ".slopkit/plans/tasks/issue-3/plan.md",
      ".slopkit/plans/tasks/issue-3/plan.md",
    ]);
    expect(commits[1]?.actions[0]?.content).toMatch(/^---\nmr_iid: 12\n---\n/);
    expect(notes).toHaveLength(1);
    expect(notes[0]?.body).toContain("Opened pull request #12 for @alice");
  });

  it("links the open change instead of opening a second", async () => {
    const { forge, notes, created } = fakeForge({
      open: [{ number: 5, id: 500, title: "x", state: "open", labels: [], url: "https://github.com/acme/app/pull/5" } as unknown as Change],
    });
    const outcome = await openLaneFromIssue(forge, {
      issueNumber: 3,
      role: "scaffolder",
      defaultBranch: "main",
    });
    expect(outcome).toEqual({ action: "exists", number: 5, url: "https://github.com/acme/app/pull/5" });
    expect(created).toHaveLength(0);
    expect(notes[0]?.body).toContain("pull request #5");
  });

  it("explains which roles start from an issue", async () => {
    const { forge, notes, created } = fakeForge();
    const outcome = await openLaneFromIssue(forge, {
      issueNumber: 3,
      role: "reviewer",
      defaultBranch: "main",
    });
    expect(outcome).toEqual({ action: "unsupported", role: "reviewer" });
    expect(created).toHaveLength(0);
    expect(notes[0]?.body).toContain("/agency scaffolder");
    expect(notes[0]?.body).toContain("pull request");
  });

  it("does nothing for a closed issue", async () => {
    const { forge, notes, created } = fakeForge({ issue: { state: "closed" } });
    expect(
      await openLaneFromIssue(forge, { issueNumber: 3, role: "planner", defaultBranch: "main" }),
    ).toEqual({ action: "closed" });
    expect(created).toHaveLength(0);
    expect(notes).toHaveLength(0);
  });
});

describe("summonLaneLabels", () => {
  it("puts a plain change on the lane at the summoned role's step", () => {
    expect(summonLaneLabels("developer", ["bug"])).toEqual(["bug", "kit::task", "status::ready"]);
    expect(summonLaneLabels("planner", [])).toEqual(["kit::task", "status::draft"]);
    expect(summonLaneLabels("scaffolder", [])).toEqual(["kit::spec", "status::draft"]);
    // A kind the change already has is kept.
    expect(summonLaneLabels("developer", ["kit::docs"])).toEqual(["kit::docs", "status::ready"]);
  });

  it("leaves a change with a status, and the one-off roles, alone", () => {
    expect(summonLaneLabels("developer", ["kit::task", "status::approved"])).toBeNull();
    expect(summonLaneLabels("reviewer", [])).toBeNull();
    expect(summonLaneLabels("tester", [])).toBeNull();
  });
});

describe("issueOfLaneBranch", () => {
  it("reads the issue a lane branch was opened for", () => {
    expect(issueOfLaneBranch("plan/issue-3")).toBe(3);
    expect(issueOfLaneBranch("spec/issue-12")).toBe(12);
  });

  it("is null for any other branch", () => {
    expect(issueOfLaneBranch("feature/issue-3")).toBeNull();
    expect(issueOfLaneBranch("plan/issue-3-extra")).toBeNull();
    expect(issueOfLaneBranch(undefined)).toBeNull();
  });
});

describe("closeLaneIssue", () => {
  function issueForge(state: Issue["state"]) {
    const notes: string[] = [];
    const patches: Array<{ number: number; patch: unknown }> = [];
    const forge = {
      kind: "github" as const,
      getIssue: async (number: number): Promise<Issue> => ({
        number,
        title: "slugify: optional maximum length",
        description: "",
        state,
        url: `https://github.com/acme/app/issues/${number}`,
      }),
      addIssueNote: async (_number: number, body: string) => {
        notes.push(body);
        return {};
      },
      updateIssue: async (number: number, patch: unknown) => {
        patches.push({ number, patch });
      },
    };
    return { forge, notes, patches };
  }

  it("closes the open issue with a note naming the merged change", async () => {
    const { forge, notes, patches } = issueForge("open");
    expect(await closeLaneIssue(forge, { issueNumber: 3, changeNumber: 4 })).toBe("closed");
    expect(patches).toEqual([{ number: 3, patch: { state: "closed" } }]);
    expect(notes).toEqual(["Done in #4, which merged."]);
  });

  it("leaves a closed issue alone", async () => {
    const { forge, notes, patches } = issueForge("closed");
    expect(await closeLaneIssue(forge, { issueNumber: 3, changeNumber: 4 })).toBe("already-closed");
    expect(patches).toEqual([]);
    expect(notes).toEqual([]);
  });
});
