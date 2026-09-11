import { describe, expect, it, vi } from "vitest";
import {
  decidePreflight,
  gatherPreflightFromGitLab,
  humanLabelChangeAfter,
  isBotUser,
  kitRoleUsername,
  lastSuccessfulAgentNote,
  type LabelEventWithUser,
  type MrNote,
} from "./preflight.ts";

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
});
