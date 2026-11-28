import { describe, expect, it, vi } from "vitest";
import {
  decidePreflight,
  diffNoteLocation,
  gatherPreflightFromGitLab,
  humanLabelChangeAfter,
  isBotUser,
  kitRoleUsername,
  lastSuccessfulAgentNote,
  type LabelEventWithUser,
  type MrNote,
} from "./preflight.ts";
import { START_NOTE_MARKER } from "../gitlab/start-note.ts";

describe("isBotUser / kitRoleUsername", () => {
  it("detects GitLab bot flag and username patterns", () => {
    expect(isBotUser({ bot: true, username: "alice" })).toBe(true);
    expect(isBotUser({ username: "group_158_bot_abc" })).toBe(true);
    expect(isBotUser({ username: "kit-scaffolder" })).toBe(true);
    expect(isBotUser({ username: "wsosnowski" })).toBe(false);
    expect(isBotUser(null)).toBe(false);
  });

  it("maps role to kit-* username", () => {
    expect(kitRoleUsername("scaffolder")).toBe("kit-scaffolder");
    expect(kitRoleUsername("developer")).toBe("kit-developer");
  });
});

describe("lastSuccessfulAgentNote", () => {
  it("returns newest non-system note from this role", () => {
    const notes: MrNote[] = [
      {
        id: 1,
        body: "old",
        createdAt: "2026-01-01T10:00:00Z",
        author: "kit-scaffolder",
      },
      {
        id: 2,
        body: "newer",
        createdAt: "2026-01-02T10:00:00Z",
        author: "kit-scaffolder",
      },
      {
        id: 3,
        body: "planner",
        createdAt: "2026-01-03T10:00:00Z",
        author: "kit-planner",
      },
      {
        id: 4,
        body: "system",
        createdAt: "2026-01-04T10:00:00Z",
        author: "kit-scaffolder",
        system: true,
      },
    ];
    expect(lastSuccessfulAgentNote(notes, "scaffolder")?.id).toBe(2);
    expect(lastSuccessfulAgentNote(notes, "planner")?.id).toBe(3);
    expect(lastSuccessfulAgentNote(notes, "developer")).toBeNull();
  });
});

describe("diffNoteLocation", () => {
  it("formats path:line from new_path/new_line", () => {
    expect(diffNoteLocation({
      new_path: "src/foo.ts",
      old_path: "src/foo.ts",
      new_line: 42,
      old_line: 40,
    })).toBe("src/foo.ts:42");
  });

  it("formats a line range when start and end differ", () => {
    expect(diffNoteLocation({
      new_path: "src/foo.ts",
      line_range: {
        start: { new_line: 10 },
        end: { new_line: 15 },
      },
    })).toBe("src/foo.ts:10-15");
  });

  it("falls back to old_path:old_line for deletions", () => {
    expect(diffNoteLocation({
      old_path: "gone.ts",
      old_line: 7,
    })).toBe("gone.ts:7");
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

  it("skips when prior kit-* note and no human label change", () => {
    const decision = decidePreflight({
      ...base,
      notes: [{
        id: 1,
        body: "refined the spec",
        createdAt: "2026-01-02T10:00:00Z",
        author: "kit-scaffolder",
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
        author: "kit-developer",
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
        author: "kit-planner",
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
        author: "kit-scaffolder",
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
          author: "kit-scaffolder",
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

  it("skips a re-mention when the last note is from kit-operator", () => {
    // Locks decision 3: the operator bypasses preflight in the relay, so this
    // latch is what would otherwise drop a second @kit-operator dispatch.
    const decision = decidePreflight({
      ...base,
      role: "operator",
      notes: [{
        id: 1,
        body: "handled the mention",
        createdAt: "2026-01-02T10:00:00Z",
        author: "kit-operator",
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
          author: "kit-developer",
        },
        {
          id: 37740,
          body: "Looks good.",
          createdAt: "2026-09-12T12:35:41.942Z",
          author: "kit-tester",
        },
      ],
      commits: [],
      baseMessage: "MR !2 kit/status labels updated",
      labelEvents: [
        {
          action: "add",
          label: "kit::task",
          createdAt: "2026-09-12T12:27:19.555Z",
          user: { username: "kit-scaffolder" },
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
          user: { username: "kit-developer" },
        },
        {
          action: "remove",
          label: "status::ready",
          createdAt: "2026-09-12T12:30:35.160Z",
          user: { username: "kit-developer" },
        },
        {
          action: "add",
          label: "status::ready-for-review",
          createdAt: "2026-09-12T12:31:22.885Z",
          user: { username: "kit-developer" },
        },
        {
          action: "remove",
          label: "status::in-progress",
          createdAt: "2026-09-12T12:31:22.885Z",
          user: { username: "kit-developer" },
        },
        {
          action: "add",
          label: "status::approved",
          createdAt: "2026-09-12T12:32:57.575Z",
          user: { username: "kit-reviewer" },
        },
        {
          action: "remove",
          label: "status::ready-for-review",
          createdAt: "2026-09-12T12:32:57.575Z",
          user: { username: "kit-reviewer" },
        },
        {
          action: "add",
          label: "status::deploy-approved",
          createdAt: "2026-09-12T12:35:50.362Z",
          user: { username: "kit-tester" },
        },
        {
          action: "remove",
          label: "status::approved",
          createdAt: "2026-09-12T12:35:50.362Z",
          user: { username: "kit-tester" },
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
        author: "kit-developer",
      }],
      commits: [],
      baseMessage: "labels updated",
      labelEvents: [
        {
          action: "add",
          label: "status::ready-for-review",
          createdAt: "2026-01-02T09:59:00Z",
          user: { username: "kit-developer" },
        },
        {
          action: "add",
          label: "status::changes-requested",
          createdAt: "2026-01-02T11:00:00Z",
          user: { username: "kit-reviewer" },
        },
        {
          action: "remove",
          label: "status::ready-for-review",
          createdAt: "2026-01-02T11:00:00Z",
          user: { username: "kit-reviewer" },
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
        author: "kit-developer",
      }],
      commits: [],
      baseMessage: "labels updated",
      labelEvents: [
        {
          action: "add",
          label: "status::ready-for-review",
          createdAt: "2026-01-02T09:59:00Z",
          user: { username: "kit-developer" },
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
      author: "kit-developer",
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
      baseMessage: "@kit-developer retry the failing test",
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
        "The operator asked for this run by mentioning @kit-developer",
      );
      // The human-change claim would be false for this wake.
      expect(forced.message).not.toContain(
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
      author: "kit-documenter",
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
      author: "kit-developer",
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
        author: "kit-developer",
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
      baseMessage: "@kit-developer retry",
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

describe("gatherPreflightFromGitLab", () => {
  it("does not list MR pipelines or job traces", async () => {
    const paths: string[] = [];
    const prev = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      paths.push(url);
      if (url.includes("/resource_label_events")) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes("/discussions")) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes("/notes")) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes("/commits")) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes("/merge_requests/3")) {
        return new Response(
          JSON.stringify({
            title: "SPEC: demo",
            labels: ["kit::spec"],
            description: "",
          }),
          { status: 200 },
        );
      }
      return new Response("unexpected", { status: 500 });
    }) as typeof fetch;
    try {
      const decision = await gatherPreflightFromGitLab({
        env: {
          apiUrl: "https://gitlab.example/api/v4",
          token: "tok",
          projectId: "42",
          mrIid: 3,
        },
        role: "scaffolder",
        baseMessage: "go",
      });
      expect(decision.skip).toBe(false);
      expect(paths.some((p) => p.includes("/pipelines"))).toBe(false);
      expect(paths.some((p) => p.includes("/jobs"))).toBe(false);
      expect(paths.some((p) => p.includes("/trace"))).toBe(false);
      expect(paths).toHaveLength(4);
    } finally {
      globalThis.fetch = prev;
    }
  });

  it("carries the nightly re-drive into the decision and unlocks the latch", async () => {
    const prev = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes("/resource_label_events")) {
        return new Response(
          JSON.stringify([{
            action: "add",
            label: { name: "status::ready" },
            created_at: "2026-11-21T02:13:32.000Z",
            user: { username: "kit-planner" },
          }]),
          { status: 200 },
        );
      }
      if (url.includes("/discussions")) {
        return new Response(
          JSON.stringify([{
            id: "d1",
            notes: [{
              id: 61,
              system: false,
              body: "Implementation done.",
              created_at: "2026-11-21T03:00:00.000Z",
              author: { username: "kit-developer" },
            }],
          }]),
          { status: 200 },
        );
      }
      if (url.includes("/commits")) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes("/merge_requests/3")) {
        return new Response(
          JSON.stringify({
            title: "A stall the nightly names",
            labels: ["kit::task", "status::ready"],
            description: "",
          }),
          { status: 200 },
        );
      }
      return new Response("unexpected", { status: 500 });
    }) as typeof fetch;
    try {
      const env = {
        apiUrl: "https://gitlab.example/api/v4",
        token: "tok",
        projectId: "42",
        mrIid: 3,
      };
      const plain = await gatherPreflightFromGitLab({
        env,
        role: "developer",
        baseMessage: "nightly",
      });
      expect(plain.skip).toBe(true);

      const decision = await gatherPreflightFromGitLab({
        env,
        role: "developer",
        baseMessage: "nightly",
        redrive: {
          statusLabel: "status::ready",
          clockAt: "2026-11-21T02:13:32.000Z",
        },
      });
      expect(decision.skip).toBe(false);
      if (!decision.skip) {
        expect(decision.message).toContain("The nightly re-drive asked for this run");
      }
    } finally {
      globalThis.fetch = prev;
    }
  });

  it("loads discussion threads with diff locations into the prompt", async () => {
    const paths: string[] = [];
    const prev = globalThis.fetch;
    globalThis.fetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      paths.push(url);
      if (url.includes("/resource_label_events")) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes("/discussions")) {
        return new Response(
          JSON.stringify([
            {
              id: "d1",
              notes: [
                {
                  id: 1128,
                  type: "DiffNote",
                  body: "rename this helper",
                  system: false,
                  created_at: "2026-03-04T09:17:22.520Z",
                  author: { username: "alice" },
                  position: {
                    old_path: "src/foo.ts",
                    new_path: "src/foo.ts",
                    old_line: 42,
                    new_line: 42,
                  },
                },
              ],
            },
          ]),
          { status: 200 },
        );
      }
      if (url.includes("/notes")) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes("/commits")) {
        return new Response(JSON.stringify([]), { status: 200 });
      }
      if (url.includes("/merge_requests/3")) {
        return new Response(
          JSON.stringify({
            title: "feat: helpers",
            labels: ["kit::task"],
            description: "",
          }),
          { status: 200 },
        );
      }
      return new Response("unexpected", { status: 500 });
    }) as typeof fetch;
    try {
      const decision = await gatherPreflightFromGitLab({
        env: {
          apiUrl: "https://gitlab.example/api/v4",
          token: "tok",
          projectId: "42",
          mrIid: 3,
        },
        role: "developer",
        baseMessage: "Address review comments.",
      });
      expect(decision.skip).toBe(false);
      expect(paths.some((p) =>
        p.includes("/discussions") && p.includes("per_page=100")
      )).toBe(true);
      if (!decision.skip) {
        expect(decision.message).toContain("rename this helper");
        expect(decision.message).toContain("src/foo.ts:42");
      }
    } finally {
      globalThis.fetch = prev;
    }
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
    author: "kit-developer",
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
    author: "kit-developer",
  };

  it("never anchors on a start note", () => {
    expect(lastSuccessfulAgentNote([report, startNote], "developer")?.id).toBe(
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
      "previous @kit-developer note at 2026-01-02T10:00:00Z (note #2)",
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
