import { describe, expect, it } from "vitest";
import { agentUsernameForRole } from "../agents/role-username.ts";
import {
  buildAgentMessage,
  decidePreflight,
  humanLabelChangeAfter,
  isBotUser,
  lastSuccessfulAgentNote,
} from "./preflight.ts";
import type {
  LabelEventWithUser,
  MrNote,
} from "../gitlab/mr-context-rows.ts";
import { START_NOTE_MARKER } from "../gitlab/start-note.ts";

describe("isBotUser / agentUsernameForRole", () => {
  it("detects GitLab bot flag and username patterns", () => {
    expect(isBotUser({ bot: true, username: "alice" })).toBe(true);
    expect(isBotUser({ username: "group_158_bot_abc" })).toBe(true);
    expect(isBotUser({ username: "bot-scaffolder" })).toBe(true);
    expect(isBotUser({ username: "wsosnowski" })).toBe(false);
    expect(isBotUser(null)).toBe(false);
  });

  it("maps role to bot-* username", () => {
    expect(agentUsernameForRole("scaffolder")).toBe("bot-scaffolder");
    expect(agentUsernameForRole("developer")).toBe("bot-developer");
  });
});

describe("lastSuccessfulAgentNote", () => {
  it("returns newest non-system note from this role", () => {
    const notes: MrNote[] = [
      {
        id: 1,
        body: "old",
        createdAt: "2026-01-01T10:00:00Z",
        author: "bot-scaffolder",
      },
      {
        id: 2,
        body: "newer",
        createdAt: "2026-01-02T10:00:00Z",
        author: "bot-scaffolder",
      },
      {
        id: 3,
        body: "planner",
        createdAt: "2026-01-03T10:00:00Z",
        author: "bot-planner",
      },
      {
        id: 4,
        body: "system",
        createdAt: "2026-01-04T10:00:00Z",
        author: "bot-scaffolder",
        system: true,
      },
    ];
    expect(lastSuccessfulAgentNote(notes, "scaffolder")?.id).toBe(2);
    expect(lastSuccessfulAgentNote(notes, "planner")?.id).toBe(3);
    expect(lastSuccessfulAgentNote(notes, "developer")).toBeNull();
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

  it("counts a human question as a label change worth a wake", () => {
    // A person removing the agent's question label is a decision: the agent
    // must re-run to read it.
    expect(humanLabelChangeAfter([
      {
        action: "remove",
        label: "human::question",
        createdAt: "2026-01-04T10:00:00Z",
        user: { username: "alice" },
      },
    ], "2026-01-04T09:00:00Z")?.label).toBe("human::question");
  });

  it("counts the relay's clear of an answered question, not its bot actor", () => {
    // The relay clears human::question with the kit-relay token. Treating that
    // as bot noise skips the agent the answer is meant to unblock.
    expect(humanLabelChangeAfter([
      {
        action: "remove",
        label: "human::question",
        createdAt: "2026-01-04T10:00:00Z",
        user: { username: "kit-relay", bot: true },
      },
    ], "2026-01-04T09:00:00Z")?.label).toBe("human::question");
  });

  it("still ignores a bot status label", () => {
    expect(humanLabelChangeAfter([
      {
        action: "add",
        label: "status::deploy-approved",
        createdAt: "2026-01-04T10:00:00Z",
        user: { username: "kit-relay", bot: true },
      },
    ], "2026-01-04T09:00:00Z")).toBeNull();
  });
});

describe("decidePreflight", () => {
  const base = {
    role: "scaffolder",
    mr: {
      title: "SPEC: demo",
      labels: ["kit::spec", "status::draft"],
      description: "A demo spec",
    },
    notes: [] as MrNote[],
    commits: [] as [],
    baseMessage: "Refine the kit::spec work on this MR.",
    labelEvents: [] as LabelEventWithUser[],
  };

  it("skips when prior bot-* note and no human label change", () => {
    const decision = decidePreflight({
      ...base,
      notes: [{
        id: 1,
        body: "refined the spec",
        createdAt: "2026-01-02T10:00:00Z",
        author: "bot-scaffolder",
      }],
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
    if (decision.skip) expect(decision.reason).toMatch(/already posted/);
  });

  it("re-runs on the relay's cleared human::question", () => {
    const decision = decidePreflight({
      ...base,
      role: "developer",
      notes: [{
        id: 1,
        body: "pushed the fix",
        createdAt: "2026-01-02T10:00:00Z",
        author: "bot-developer",
      }],
      labelEvents: [{
        action: "remove",
        label: "human::question",
        createdAt: "2026-01-03T10:00:00Z",
        user: { username: "kit-relay", bot: true },
      }],
    });
    expect(decision.skip).toBe(false);
  });

  it("runs on first success absence", () => {
    const decision = decidePreflight({
      ...base,
      notes: [{
        id: 1,
        body: "looking",
        createdAt: "2026-01-02T10:00:00Z",
        author: "bot-planner",
      }],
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
      notes: [{
        id: 1,
        body: "refined",
        createdAt: "2026-01-02T10:00:00Z",
        author: "bot-scaffolder",
      }],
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
      notes: [
        {
          id: 1,
          body: "refined",
          createdAt: "2026-01-02T10:00:00Z",
          author: "bot-scaffolder",
        },
        {
          id: 9,
          body: "please go deeper on auth",
          createdAt: "2026-01-03T12:00:00Z",
          author: "alice",
        },
      ],
    });
    expect(decision.skip).toBe(false);
    if (!decision.skip) {
      expect(decision.message).toContain("please go deeper on auth");
    }
  });

  it("skips a re-mention when the last note is from bot-operator", () => {
    // Locks decision 3: the operator bypasses preflight in the relay, so this
    // latch is what would otherwise drop a second @bot-operator dispatch.
    const decision = decidePreflight({
      ...base,
      role: "operator",
      notes: [{
        id: 1,
        body: "handled the mention",
        createdAt: "2026-01-02T10:00:00Z",
        author: "bot-operator",
      }],
    });
    expect(decision.skip).toBe(true);
    if (decision.skip) expect(decision.reason).toMatch(/already posted/);
  });

  it("re-runs developer when another agent advances status to deploy-approved", () => {
    const decision = decidePreflight({
      role: "developer",
      mr: {
        title: "Draft: Add hello.txt",
        labels: ["kit::task", "status::deploy-approved"],
        description: "tiny task",
      },
      notes: [
        {
          id: 37735,
          body: "Implementation done. Status → ready-for-review.",
          createdAt: "2026-09-12T12:31:27.446Z",
          author: "bot-developer",
        },
        {
          id: 37740,
          body: "Looks good.",
          createdAt: "2026-09-12T12:35:41.942Z",
          author: "bot-tester",
        },
      ],
      commits: [],
      baseMessage: "MR !2 kit/status labels updated",
      labelEvents: [
        {
          action: "add",
          label: "kit::task",
          createdAt: "2026-09-12T12:27:19.555Z",
          user: { username: "bot-scaffolder" },
        },
        {
          action: "add",
          label: "status::ready",
          createdAt: "2026-09-12T12:29:20.122Z",
          user: { username: "group_365_bot_x", bot: true },
        },
        {
          action: "add",
          label: "status::in-progress",
          createdAt: "2026-09-12T12:30:35.160Z",
          user: { username: "bot-developer" },
        },
        {
          action: "remove",
          label: "status::ready",
          createdAt: "2026-09-12T12:30:35.160Z",
          user: { username: "bot-developer" },
        },
        {
          action: "add",
          label: "status::ready-for-review",
          createdAt: "2026-09-12T12:31:22.885Z",
          user: { username: "bot-developer" },
        },
        {
          action: "remove",
          label: "status::in-progress",
          createdAt: "2026-09-12T12:31:22.885Z",
          user: { username: "bot-developer" },
        },
        {
          action: "add",
          label: "status::approved",
          createdAt: "2026-09-12T12:32:57.575Z",
          user: { username: "bot-reviewer" },
        },
        {
          action: "remove",
          label: "status::ready-for-review",
          createdAt: "2026-09-12T12:32:57.575Z",
          user: { username: "bot-reviewer" },
        },
        {
          action: "add",
          label: "status::deploy-approved",
          createdAt: "2026-09-12T12:35:50.362Z",
          user: { username: "bot-tester" },
        },
        {
          action: "remove",
          label: "status::approved",
          createdAt: "2026-09-12T12:35:50.362Z",
          user: { username: "bot-tester" },
        },
      ],
    });
    expect(decision.skip).toBe(false);
    if (!decision.skip) {
      expect(decision.priorSuccessAt).toBe("2026-09-12T12:31:27.446Z");
      expect(decision.message).toContain("status::deploy-approved");
    }
  });

  it("re-runs developer when reviewer requests changes after implement", () => {
    const decision = decidePreflight({
      role: "developer",
      mr: {
        title: "feat: hello",
        labels: ["kit::task", "status::changes-requested"],
        description: "",
      },
      notes: [{
        id: 1,
        body: "Implementation done.",
        createdAt: "2026-01-02T10:00:00Z",
        author: "bot-developer",
      }],
      commits: [],
      baseMessage: "labels updated",
      labelEvents: [
        {
          action: "add",
          label: "status::ready-for-review",
          createdAt: "2026-01-02T09:59:00Z",
          user: { username: "bot-developer" },
        },
        {
          action: "add",
          label: "status::changes-requested",
          createdAt: "2026-01-02T11:00:00Z",
          user: { username: "bot-reviewer" },
        },
        {
          action: "remove",
          label: "status::ready-for-review",
          createdAt: "2026-01-02T11:00:00Z",
          user: { username: "bot-reviewer" },
        },
      ],
    });
    expect(decision.skip).toBe(false);
  });

  it("still skips previous-agent developer after their own ready-for-review", () => {
    const decision = decidePreflight({
      role: "developer",
      mr: {
        title: "Draft: Add hello.txt",
        labels: ["kit::task", "status::ready-for-review"],
        description: "",
      },
      notes: [{
        id: 1,
        body: "Implementation done.",
        createdAt: "2026-01-02T10:00:00Z",
        author: "bot-developer",
      }],
      commits: [],
      baseMessage: "labels updated",
      labelEvents: [
        {
          action: "add",
          label: "status::ready-for-review",
          createdAt: "2026-01-02T09:59:00Z",
          user: { username: "bot-developer" },
        },
      ],
    });
    expect(decision.skip).toBe(true);
  });

  it("outranks the latch when the operator asked for the run", () => {
    const prior = {
      id: 61,
      body: "Implementation done.",
      createdAt: "2026-01-02T10:00:00Z",
      author: "bot-developer",
    };
    const input = {
      role: "developer",
      mr: {
        title: "Allow the operator to dispatch an agent",
        labels: ["kit::task", "status::ready"],
        description: "",
      },
      notes: [prior],
      commits: [],
      baseMessage: "@bot-developer retry the failing test",
      labelEvents: [],
    };

    const skipped = decidePreflight(input);
    expect(skipped.skip).toBe(true);

    const forced = decidePreflight({ ...input, requestedByOperator: true });
    expect(forced.skip).toBe(false);
    if (!forced.skip) {
      expect(forced.priorSuccessAt).toBe("2026-01-02T10:00:00Z");
      expect(forced.message).toContain("note #61");
      expect(forced.message).toContain(
        "The operator asked for this run by mentioning @bot-developer",
      );
      // The human-change claim would be false for this wake.
      expect(forced.message).not.toContain(
        "A human changed status/kit labels or commented since then",
      );
    }
  });

  it("outranks the latch for a dependency wake and describes the dependent task", () => {
    const waiting = {
      id: 71,
      body: "Waiting on blockers !12 and !99.",
      createdAt: "2026-01-02T10:00:00Z",
      author: "bot-planner",
    };
    const input = {
      role: "planner",
      mr: {
        title: "The dependent task",
        webUrl: "https://gitlab.example/group/project/-/merge_requests/21",
        labels: ["kit::task", "status::draft"],
        description: "A waiting task",
      },
      notes: [waiting],
      commits: [{
        shortId: "abc123",
        title: "plan: the dependent task",
        authorName: "Richard",
        authoredDate: "2026-01-02T09:00:00Z",
      }],
      baseMessage: "Blocker !12 closed without merging.",
      labelEvents: [],
    };

    const skipped = decidePreflight(input);
    expect(skipped.skip).toBe(true);

    const closed = decidePreflight({
      ...input,
      dependencyWake: { kind: "closed", blockerIid: 12 },
    });
    expect(closed.skip).toBe(false);
    if (!closed.skip) {
      expect(closed.message).toContain(
        "Listed blocker !12 closed without merging, so the task's order may need re-evaluating",
      );
      expect(closed.message).not.toContain("unblocked");
      expect(closed.message).not.toContain(
        "A human changed status/kit labels or commented since then",
      );
      // The prompt describes the dependent task, not the closed blocker.
      expect(closed.message).toContain("The dependent task");
      expect(closed.message).toContain(
        "https://gitlab.example/group/project/-/merge_requests/21",
      );
      expect(closed.message).toContain("kit::task, status::draft");
      expect(closed.message).toContain("Waiting on blockers !12 and !99.");
      expect(closed.message).toContain("plan: the dependent task");
    }

    const merged = decidePreflight({
      ...input,
      dependencyWake: { kind: "merged", blockerIid: 12 },
    });
    expect(merged.skip).toBe(false);
    if (!merged.skip) {
      expect(merged.message).toContain(
        "Listed blocker !12 merged and the task is unblocked",
      );
      expect(merged.message).not.toContain(
        "A human changed status/kit labels or commented since then",
      );
    }
  });

  /**
   * The `!239` shape: the documenter posted "merging once the pipeline is
   * green", no human touched the MR afterwards, and the pipeline then failed.
   */
  const docsAfterPromise = {
    role: "documenter",
    mr: {
      title: "docs: relay table",
      labels: ["kit::docs", "status::approved"],
      description: "One page and one relay table row.",
    },
    notes: [{
      id: 1,
      body: "Merging once its pipeline is green.",
      createdAt: "2026-11-19T06:36:42Z",
      author: "bot-documenter",
    }],
    commits: [],
    baseMessage: "MR !239 pipeline failed.",
    labelEvents: [],
  };

  it("still skips a note wake when the role already posted", () => {
    const decision = decidePreflight(docsAfterPromise);
    expect(decision.skip).toBe(true);
  });

  it("dispatches a pipeline-result wake past the latch, saying why", () => {
    const decision = decidePreflight({
      ...docsAfterPromise,
      pipelineResult: true,
    });
    expect(decision.skip).toBe(false);
    if (decision.skip) return;
    expect(decision.priorSuccessAt).toBe("2026-11-19T06:36:42Z");
    expect(decision.message).toContain("note #1");
    expect(decision.message).toContain("A pipeline result arrived since then");
    // The human-change claim would be false for this wake.
    expect(decision.message).not.toContain(
      "A human changed status/kit labels or commented since then",
    );
    // The prompt is still the one preflight builds for this MR.
    expect(decision.message).toContain("MR !239 pipeline failed.");
    expect(decision.message).toContain("kit::docs");
    expect(decision.message).toContain("One page and one relay table row.");
  });

  it("unlocks the latch for the nightly re-drive without claiming a person woke it", () => {
    const prior = {
      id: 71,
      body: "Implementation done.",
      createdAt: "2026-01-02T10:00:00Z",
      author: "bot-developer",
    };
    const input = {
      role: "developer",
      mr: {
        title: "A stall the nightly names",
        labels: ["kit::task", "status::ready"],
        description: "",
      },
      notes: [prior],
      commits: [],
      baseMessage: "Nightly re-drive of MR !244 for the developer.",
      labelEvents: [],
    };

    expect(decidePreflight(input).skip).toBe(true);

    const decision = decidePreflight({
      ...input,
      redrive: { statusLabel: "status::ready", clockAt: "2026-11-21T02:13:32Z" },
    });
    expect(decision.skip).toBe(false);
    if (!decision.skip) {
      expect(decision.priorSuccessAt).toBe("2026-01-02T10:00:00Z");
      expect(decision.message).toContain(
        "The nightly re-drive asked for this run: `status::ready` has been set since 2026-11-21T02:13:32Z",
      );
      // Neither false claim: no person commented, and the operator never spoke.
      expect(decision.message).not.toContain(
        "A human changed status/kit labels or commented since then",
      );
      expect(decision.message).not.toContain("The operator asked for this run");
    }
  });

  it("says the label is set when the re-drive could not read the clock", () => {
    const decision = decidePreflight({
      role: "developer",
      mr: {
        title: "A stall the nightly names",
        labels: ["kit::task", "status::ready"],
        description: "",
      },
      notes: [{
        id: 72,
        body: "Implementation done.",
        createdAt: "2026-01-02T10:00:00Z",
        author: "bot-developer",
      }],
      commits: [],
      baseMessage: "Nightly re-drive",
      labelEvents: [],
      redrive: { statusLabel: "status::ready", clockAt: null },
    });
    expect(decision.skip).toBe(false);
    if (!decision.skip) {
      expect(decision.message).toContain("`status::ready` is set");
    }
  });

  it("says first run when the operator requests a role that never posted", () => {
    const decision = decidePreflight({
      role: "developer",
      mr: {
        title: "Allow the operator to dispatch an agent",
        labels: ["kit::task", "status::ready"],
        description: "",
      },
      notes: [],
      commits: [],
      baseMessage: "@bot-developer retry",
      labelEvents: [],
      requestedByOperator: true,
    });

    expect(decision.skip).toBe(false);
    if (!decision.skip) {
      expect(decision.message).toContain("First run for this role");
    }
  });

  it("puts up to 50 user notes in the prompt, with diff locations", () => {
    const notes: MrNote[] = Array.from({ length: 51 }, (_, i) => ({
      id: i + 1,
      body: `note-${i + 1}`,
      createdAt: "2026-01-02T10:00:00Z",
      author: "alice",
    }));
    notes[0] = {
      id: 1,
      body: "rename this helper",
      createdAt: "2026-01-02T10:00:00Z",
      author: "alice",
      location: "src/foo.ts:42",
    };
    const decision = decidePreflight({ ...base, notes });
    expect(decision.skip).toBe(false);
    if (decision.skip) return;
    expect(decision.message).toContain("note-50");
    expect(decision.message).not.toContain("note-51");
    expect(decision.message).toContain("src/foo.ts:42");
    expect(decision.message).toContain("rename this helper");
  });
});

describe("start notes and the preflight anchor", () => {
  const base = {
    role: "developer",
    mr: {
      title: "Fix: announce on start",
      labels: ["kit::task", "status::changes-requested"],
      description: "A demo task",
    },
    commits: [] as [],
    baseMessage: "Address the review comments.",
    labelEvents: [] as LabelEventWithUser[],
  };
  const report: MrNote = {
    id: 2,
    body: "Fixed the anchor and pushed abc1234.",
    createdAt: "2026-01-02T10:00:00Z",
    author: "bot-developer",
  };
  const humanNote: MrNote = {
    id: 3,
    body: "That run died before it did anything — please retry.",
    createdAt: "2026-01-02T10:05:00Z",
    author: "alice",
  };
  const startNote: MrNote = {
    id: 4,
    body: `Rework the preflight anchor.\n\n${START_NOTE_MARKER}`,
    createdAt: "2026-01-02T10:06:00Z",
    author: "bot-developer",
  };

  it("never anchors on a start note", () => {
    expect(lastSuccessfulAgentNote([report, startNote], "developer")?.id).toBe(
      report.id,
    );
  });

  it("never anchors on the relay's note that a wake was not delivered", () => {
    // The relay posts it as the role itself, so it reads as the role's work.
    const undelivered: MrNote = {
      id: 5,
      body: "Dispatch to developer failed: trigger failed name=x status=503",
      createdAt: "2026-01-02T10:07:00Z",
      author: "bot-developer",
    };
    expect(lastSuccessfulAgentNote([undelivered], "developer")).toBeNull();
    expect(lastSuccessfulAgentNote([report, undelivered], "developer")?.id).toBe(
      report.id,
    );
  });

  it("runs the wake a start note would have swallowed", () => {
    // The run that posted the start note died: the newest real note is the
    // report, and the human request came after it, so the retry runs.
    const decision = decidePreflight({
      ...base,
      notes: [startNote, humanNote, report],
    });
    expect(decision.skip).toBe(false);
    if (decision.skip) return;
    expect(decision.priorSuccessAt).toBe(report.createdAt);
    expect(decision.message).toContain(
      "previous @bot-developer note at 2026-01-02T10:00:00Z (note #2)",
    );
  });

  it("still skips when the newest real note has nothing after it", () => {
    const decision = decidePreflight({
      ...base,
      notes: [startNote, report],
    });
    expect(decision.skip).toBe(true);
    if (decision.skip) expect(decision.reason).toMatch(/already posted/);
  });

  it("keeps start notes out of a later prompt's notes, for any role", () => {
    const decision = decidePreflight({
      ...base,
      notes: [startNote, humanNote, report],
    });
    expect(decision.skip).toBe(false);
    if (decision.skip) return;
    expect(decision.message).toContain("please retry");
    expect(decision.message).toContain("Fixed the anchor");
    expect(decision.message).not.toContain("Rework the preflight anchor");
  });
});

describe("buildAgentMessage branches", () => {
  const base = {
    baseMessage: "wake",
    role: "reviewer",
    notes: [],
    commits: [],
    priorSuccessAt: null,
    priorNoteId: null,
    labelEvents: [],
  };

  it("names the source and target, the review's fixed point", () => {
    const text = buildAgentMessage({
      ...base,
      mr: {
        title: "t",
        labels: [],
        description: "",
        sourceBranch: "spec/issue-3",
        targetBranch: "main",
      },
    });
    expect(text).toContain("- Branches: `spec/issue-3` into `main`");
  });

  it("leaves the line out when the forge did not say", () => {
    const text = buildAgentMessage({
      ...base,
      mr: { title: "t", labels: [], description: "" },
    });
    expect(text).not.toContain("Branches:");
  });
});
