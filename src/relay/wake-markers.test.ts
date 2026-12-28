import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { agentUsernameForRole } from "../agents/role-username.ts";
type GitLabAward = { name: string; user?: { username?: string } };
import type { AgentWork } from "./types.ts";
import {
  castWakeMarker,
  failureMarkerPlan,
  markerTargetLabel,
  readSessionContext,
  redactToken,
  relayRoleToken,
  resolveWakeMarkerPlan,
  WAKE_MARKERS,
  wakeMarkerPlanFromTurn,
  type WakeMarkerClient,
  type WakeMarkerPlan,
} from "./wake-markers.ts";

const work: AgentWork = {
  projectId: "42",
  mrIid: 3,
  mrId: 1001,
  role: "developer",
  message: "please deepen auth",
  reason: "human_note",
  mode: "agent",
};

type Calls = {
  list: Array<{ change: number; noteId?: number }>;
  write: Array<{ change: number; name: string; noteId?: number }>;
};

/** A fake GitLab that answers the way the real one does for the read+write pair. */
function fakeGitlab(opts: {
  awards?: (call: { change: number; noteId?: number }) => GitLabAward[];
  write?: (
    call: { change: number; name: string; noteId?: number },
  ) => Promise<{ duplicate: boolean }>;
} = {}): { client: WakeMarkerClient; calls: Calls } {
  const calls: Calls = { list: [], write: [] };
  return {
    calls,
    client: {
      listReactions: (call) => {
        calls.list.push(call);
        return Promise.resolve(opts.awards?.(call) ?? []);
      },
      addReaction: (call) => {
        calls.write.push(call);
        return opts.write?.(call) ?? Promise.resolve({ duplicate: false });
      },
    },
  };
}

function plan(overrides: Partial<WakeMarkerPlan> = {}): WakeMarkerPlan {
  return {
    moment: "start",
    role: "developer",
    projectId: "42",
    mrIid: 3,
    target: { kind: "comment", noteId: 9001 },
    token: "glpat-role-token",
    apiUrl: "https://gitlab.example/api/v4",
    ...overrides,
  };
}

function recorder(): { lines: string[]; log: (line: string) => void } {
  const lines: string[] = [];
  return { lines, log: (line) => lines.push(line) };
}

describe("resolveWakeMarkerPlan", () => {
  it("marks the comment a note-carrying wake came from", () => {
    const resolved = resolveWakeMarkerPlan({
      moment: "start",
      role: "developer",
      projectId: "42",
      mrIid: 3,
      noteId: 9001,
      token: "t",
      apiUrl: "https://gitlab.example/api/v4",
    });
    expect(resolved.target).toEqual({ kind: "comment", noteId: 9001 });
    expect(resolved.skip).toBeUndefined();
  });

  it("marks the MR for a wake that carried no comment", () => {
    const resolved = resolveWakeMarkerPlan({
      moment: "failed",
      role: "developer",
      projectId: "42",
      mrIid: 3,
      noteId: null,
      token: "t",
      apiUrl: "https://gitlab.example/api/v4",
    });
    expect(resolved.target).toEqual({ kind: "merge_request" });
    expect(resolved.skip).toBeUndefined();
  });

  it("casts nothing without an MR, whatever the target", () => {
    for (const moment of ["start", "finish", "failed"] as const) {
      const resolved = resolveWakeMarkerPlan({
        moment,
        role: "developer",
        projectId: "42",
        mrIid: 0,
        noteId: 12,
        token: "t",
        apiUrl: "https://gitlab.example/api/v4",
      });
      expect(resolved.target, moment).toBeNull();
      expect(resolved.skip, moment).toBe("no-mr-context");
    }
  });

  it("casts nothing for a wake that expects no reply, comment or MR", () => {
    for (const noteId of [9001, null]) {
      const resolved = resolveWakeMarkerPlan({
        moment: "start",
        role: "scaffolder",
        mode: "split",
        projectId: "42",
        mrIid: 3,
        noteId,
        token: "t",
        apiUrl: "https://gitlab.example/api/v4",
      });
      expect(resolved.skip).toBe("wake-expects-no-reply");
    }
  });

  it("reuses the reply predicate for the conversation roles", () => {
    for (const role of ["steward", "operator"]) {
      const resolved = resolveWakeMarkerPlan({
        moment: "start",
        role,
        projectId: "42",
        mrIid: 3,
        noteId: 7,
        token: "t",
        apiUrl: "https://gitlab.example/api/v4",
      });
      expect(resolved.skip, role).toBe("wake-expects-no-reply");
    }
  });
});

describe("wakeMarkerPlanFromTurn", () => {
  const env = {
    CI_PROJECT_ID: "42",
    CI_MERGE_REQUEST_IID: "3",
    GITLAB_TOKEN: "glpat-role",
    GITLAB_GROUP_ACCESS_TOKEN: "glpat-group",
    GITLAB_HOST: "gitlab.techtailors.net",
  } as NodeJS.ProcessEnv;

  it("targets the turn's comment and names the moment", () => {
    for (const moment of ["start", "finish"] as const) {
      const resolved = wakeMarkerPlanFromTurn({
        moment,
        role: "developer",
        context: { mrIid: 3, noteId: 9001, wakeExpectsReply: true },
        env,
      });
      expect(resolved.moment).toBe(moment);
      expect(resolved.target).toEqual({ kind: "comment", noteId: 9001 });
      expect(resolved.token).toBe("glpat-role");
      expect(resolved.apiUrl).toBe("https://gitlab.techtailors.net/api/v4");
    }
  });

  it("marks the MR when the turn's note id is null or absent", () => {
    for (const context of [
      { mrIid: 3, noteId: null, wakeExpectsReply: true },
      { mrIid: 3, wakeExpectsReply: true },
    ]) {
      expect(wakeMarkerPlanFromTurn({ moment: "start", role: "developer", context, env })
        .target).toEqual({ kind: "merge_request" });
    }
  });

  it("reads the project id from the environment, then the payload", () => {
    const fromEnv = wakeMarkerPlanFromTurn({
      moment: "start",
      role: "developer",
      context: { projectId: 99, mrIid: 3 },
      env,
    });
    expect(fromEnv.projectId).toBe("42");
    const fromPayload = wakeMarkerPlanFromTurn({
      moment: "start",
      role: "developer",
      context: { projectId: 99, mrIid: 3 },
      env: { ...env, CI_PROJECT_ID: "" },
    });
    expect(fromPayload.projectId).toBe("99");
  });

  it("falls back to CI_MERGE_REQUEST_IID and never casts without the reply flag's truth", () => {
    const resolved = wakeMarkerPlanFromTurn({
      moment: "start",
      role: "developer",
      context: { noteBody: "hi" },
      env,
    });
    expect(resolved.mrIid).toBe(3);
    expect(resolved.skip).toBeUndefined();
    expect(
      wakeMarkerPlanFromTurn({
        moment: "start",
        role: "developer",
        context: { mrIid: 3, wakeExpectsReply: false },
        env,
      }).skip,
    ).toBe("wake-expects-no-reply");
  });

  it("never borrows the group token", () => {
    const resolved = wakeMarkerPlanFromTurn({
      moment: "start",
      role: "developer",
      context: { mrIid: 3, noteId: 9001 },
      env: { ...env, GITLAB_TOKEN: "" },
    });
    expect(resolved.token).toBe("");
    expect(resolved.skip).toBe("no-role-token");
  });
});

describe("failureMarkerPlan", () => {
  it("marks the comment a failed wake came from", async () => {
    const resolved = await failureMarkerPlan({
      work: { ...work, noteId: 9001 },
      env: { KIT_TOKEN_DEVELOPER: "glpat-dev" } as NodeJS.ProcessEnv,
    });
    expect(resolved.moment).toBe("failed");
    expect(resolved.target).toEqual({ kind: "comment", noteId: 9001 });
    expect(resolved.token).toBe("glpat-dev");
  });

  it("marks the MR for a wake with no comment", async () => {
    const resolved = await failureMarkerPlan({
      work,
      env: { KIT_TOKEN_DEVELOPER: "glpat-dev" } as NodeJS.ProcessEnv,
    });
    expect(resolved.target).toEqual({ kind: "merge_request" });
  });

  it("uses the role's own PAT and not the failure note's fallbacks", async () => {
    const env = {
      KIT_TOKEN_DOCUMENTER: "glpat-doc",
      GITLAB_TOKEN: "glpat-bot",
    } as NodeJS.ProcessEnv;
    expect(await relayRoleToken("developer", env)).toBe("");
    expect((await failureMarkerPlan({ work, env })).skip).toBe("no-role-token");
  });
});

describe("castWakeMarker", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reads then writes the comment that carried the wake", async () => {
    const gitlab = fakeGitlab();
    const log = recorder();
    const outcome = await castWakeMarker(plan(), {
      client: gitlab.client,
      log: log.log,
    });
    expect(outcome).toBe("cast");
    expect(gitlab.calls.list).toEqual([{ change: 3, noteId: 9001 }]);
    expect(gitlab.calls.write).toEqual([
      { change: 3, name: WAKE_MARKERS.start, noteId: 9001 },
    ]);
    expect(log.lines).toEqual([
      "wake-marker role=developer target=comment:9001 marker=eyes outcome=cast",
    ]);
  });

  it("writes the MR when the wake had no comment", async () => {
    const gitlab = fakeGitlab();
    const log = recorder();
    const outcome = await castWakeMarker(
      plan({ moment: "failed", target: { kind: "merge_request" } }),
      { client: gitlab.client, log: log.log },
    );
    expect(outcome).toBe("cast");
    expect(gitlab.calls.list).toEqual([{ change: 3 }]);
    expect(gitlab.calls.write).toEqual([{ change: 3, name: WAKE_MARKERS.failed }]);
    expect(log.lines[0]).toContain("target=merge_request");
  });

  it("skips 👀 when this role's ✅ is already on the target", async () => {
    const gitlab = fakeGitlab({
      awards: () => [
        { name: WAKE_MARKERS.finish, user: { username: "bot-developer" } },
      ],
    });
    const log = recorder();
    const outcome = await castWakeMarker(plan(), {
      client: gitlab.client,
      log: log.log,
    });
    expect(outcome).toBe("already-present");
    expect(gitlab.calls.write).toEqual([]);
    expect(log.lines[0]).toContain("reason=finished");
  });

  it("stops at an already-present ✅ instead of writing again", async () => {
    const gitlab = fakeGitlab({
      awards: () => [
        { name: WAKE_MARKERS.finish, user: { username: "bot-developer" } },
      ],
    });
    const log = recorder();
    const outcome = await castWakeMarker(plan({ moment: "finish" }), {
      client: gitlab.client,
      log: log.log,
    });
    expect(outcome).toBe("already-present");
    expect(gitlab.calls.write).toEqual([]);
  });

  it("does not read another role's ✅ as this role's finish", async () => {
    // Awards are per user: the reviewer's reproduction. A tester woken by the
    // same comment must still cast both markers after the developer finished.
    const awards: GitLabAward[] = [
      { name: WAKE_MARKERS.start, user: { username: "bot-developer" } },
      { name: WAKE_MARKERS.finish, user: { username: "bot-developer" } },
    ];
    const gitlab = fakeGitlab({ awards: () => awards });
    const log = recorder();
    for (const moment of ["start", "finish"] as const) {
      const outcome = await castWakeMarker(plan({ role: "tester", moment }), {
        client: gitlab.client,
        log: log.log,
      });
      expect(outcome, moment).toBe("cast");
    }
    expect(gitlab.calls.write).toHaveLength(2);
  });

  it("does not read a person's 👀 or ✔️ as this role's marker", async () => {
    const awards: GitLabAward[] = [
      { name: WAKE_MARKERS.start, user: { username: "wsosnowski" } },
      { name: WAKE_MARKERS.finish, user: { username: "wsosnowski" } },
    ];
    const gitlab = fakeGitlab({ awards: () => awards });
    const log = recorder();
    expect(await castWakeMarker(plan(), {
      client: gitlab.client,
      log: log.log,
    })).toBe("cast");
  });

  it("casts one pair per role on the same comment", async () => {
    // The acceptance case end to end: two roles named in one comment each
    // collect 👀 then ✅, and a repeat of either role's wake adds nothing.
    const awards: GitLabAward[] = [];
    const clientAs = (role: string): WakeMarkerClient => {
      const username = agentUsernameForRole(role);
      return {
        listReactions: async () => [...awards],
        addReaction: async ({ name }) => {
          if (awards.some((award) =>
            award.name === name && award.user?.username === username
          )) {
            return { duplicate: true };
          }
          awards.push({ name, user: { username } });
          return { duplicate: false };
        },
      };
    };
    const log = recorder();
    const run = async (role: string) => {
      const client = clientAs(role);
      for (const moment of ["start", "finish"] as const) {
        await castWakeMarker(plan({ role, moment }), { client, log: log.log });
      }
    };
    await run("developer");
    await run("tester");
    await run("developer");
    expect(awards).toEqual([
      { name: "eyes", user: { username: "bot-developer" } },
      { name: "white_check_mark", user: { username: "bot-developer" } },
      { name: "eyes", user: { username: "bot-tester" } },
      { name: "white_check_mark", user: { username: "bot-tester" } },
    ]);
  });

  it("treats a duplicate write answer as success", async () => {
    const gitlab = fakeGitlab({ write: async () => ({ duplicate: true }) });
    const log = recorder();
    const outcome = await castWakeMarker(plan(), {
      client: gitlab.client,
      log: log.log,
    });
    expect(outcome).toBe("already-present");
    expect(log.lines[0]).toContain("reason=duplicate");
  });

  it("returns quietly and logs once when the write fails", async () => {
    const gitlab = fakeGitlab({
      write: async () => {
        throw new Error("award eyes on !3 note 9001: 500 upstream");
      },
    });
    const log = recorder();
    await expect(
      castWakeMarker(plan(), { client: gitlab.client, log: log.log }),
    ).resolves.toBe("failed");
    expect(log.lines).toHaveLength(1);
    expect(log.lines[0]).toContain("outcome=failed");
    expect(log.lines[0]).toContain("500 upstream");
  });

  it("honours the bound instead of waiting on a slow GitLab", async () => {
    const gitlab: WakeMarkerClient = {
      listReactions: () => new Promise(() => {}),
      addReaction: async () => ({ duplicate: false }),
    };
    const log = recorder();
    const started = Date.now();
    const outcome = await castWakeMarker(plan(), {
      client: gitlab,
      timeoutMs: 20,
      log: log.log,
    });
    expect(outcome).toBe("failed");
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(log.lines[0]).toContain("error=timeout");
  });

  it("casts nothing and says why when the plan skipped", async () => {
    const gitlab = fakeGitlab();
    const log = recorder();
    const outcome = await castWakeMarker(
      plan({ token: "", skip: "no-role-token" }),
      { client: gitlab.client, log: log.log },
    );
    expect(outcome).toBe("skipped");
    expect(gitlab.calls).toEqual({ list: [], write: [] });
    expect(log.lines).toEqual([
      "wake-marker role=developer target=comment:9001 marker=eyes " +
      "outcome=skipped reason=no-role-token",
    ]);
  });

  it("keeps the token, its prefix and any auth header value out of the log", async () => {
    const token = "glpat-abcdefghijklmnop";
    const gitlab = fakeGitlab({
      write: async () => {
        throw new Error(`boom PRIVATE-TOKEN: ${token} ${token.slice(0, 8)}`);
      },
    });
    const log = recorder();
    await castWakeMarker(plan({ token }), {
      client: gitlab.client,
      log: log.log,
    });
    const line = log.lines[0] ?? "";
    expect(line).not.toContain(token);
    expect(line).not.toContain(token.slice(0, 8));
    expect(line).not.toContain("glpat-");
    expect(line).toContain("PRIVATE-TOKEN: [redacted]");
  });
});

describe("redactToken", () => {
  it("removes the token whole and by its prefix", () => {
    expect(redactToken("failed glpat-secret-token here", "glpat-secret-token"))
      .toBe("failed [redacted] here");
    expect(redactToken("leak glpat-se left", "glpat-secret-token"))
      .toBe("leak [redacted] left");
  });

  it("redacts an auth header value even when no token is known", () => {
    expect(redactToken("failed Authorization: Bearer abc123", ""))
      .toBe("failed Authorization: [redacted]");
    expect(redactToken("no credential here", "")).toBe("no credential here");
  });
});

describe("readSessionContext", () => {
  it("reads the merged context the runtime rewrites each turn", () => {
    const home = mkdtempSync(join(tmpdir(), "kit-context-"));
    try {
      writeFileSync(
        join(home, "context.json"),
        JSON.stringify({ mrIid: 3, noteId: 9002, wakeExpectsReply: true }),
      );
      expect(readSessionContext({ home })).toMatchObject({ noteId: 9002 });
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("returns undefined rather than throwing on a missing or broken file", () => {
    const home = mkdtempSync(join(tmpdir(), "kit-context-"));
    try {
      expect(readSessionContext({ home })).toBeUndefined();
      writeFileSync(join(home, "context.json"), "not json");
      expect(readSessionContext({ home })).toBeUndefined();
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("markerTargetLabel", () => {
  it("names a comment by its note id and an MR by what it is", () => {
    expect(markerTargetLabel({ kind: "comment", noteId: 7 })).toBe("comment:7");
    expect(markerTargetLabel({ kind: "merge_request" })).toBe("merge_request");
    expect(markerTargetLabel(null)).toBe("none");
  });
});
