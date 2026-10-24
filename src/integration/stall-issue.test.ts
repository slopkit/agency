import { describe, expect, it, vi } from "vitest";
import type { StalledMerge } from "./approved-merge-latency.ts";
import {
  isMentionable,
  issueAlreadyRecords,
  syncStallIssue,
  stallDigest,
  type StallIssueApi,
} from "./stall-issue.ts";

function stall(iid: number, overrides: Partial<StalledMerge> = {}): StalledMerge {
  return {
    iid,
    statusLabel: "status::approved",
    reason: "conflict",
    ageHours: 24,
    ...overrides,
  };
}

const OPTS = {
  projectPath: "slopkit/agency",
  now: "2026-10-24T05:00:00.000Z",
  mentions: ["wsosnowski", "someone-else", "kit-developer"],
  labels: ["kit::stalled-merges"],
};

/** In-memory stand-in, recording every call the sink makes. */
function fakeApi(
  open: Array<{ iid: number; description: string | null }> = [],
  overrides: Partial<StallIssueApi> = {},
) {
  const calls = {
    created: [] as Array<{ title: string; description: string; labels: string[] }>,
    notes: [] as Array<{ iid: number; body: string }>,
    updates: [] as Array<{ iid: number; body: Record<string, unknown> }>,
    listed: 0,
  };
  const api: StallIssueApi = {
    listOpenIssues: () => {
      calls.listed++;
      return Promise.resolve(open);
    },
    createIssue: (input) => {
      calls.created.push(input);
      return Promise.resolve({ iid: 101 });
    },
    createIssueNote: (iid, body) => {
      calls.notes.push({ iid, body });
      return Promise.resolve({});
    },
    updateIssue: (iid, body) => {
      calls.updates.push({ iid, body });
      return Promise.resolve({});
    },
    ...overrides,
  };
  return { api, calls };
}

describe("stallDigest", () => {
  it("writes one line per stall, oldest first as given", () => {
    const digest = stallDigest([stall(59, { ageHours: 720 }), stall(65, { reason: "pipeline" })]);
    expect(digest.lines).toEqual([
      "!59 `status::approved` conflict 720h",
      "!65 `status::approved` pipeline 24h",
    ]);
  });

  it("changes the key when a reason or age changes", () => {
    expect(stallDigest([stall(59)]).key).not.toBe(
      stallDigest([stall(59, { reason: "pipeline" })]).key,
    );
    expect(stallDigest([stall(59)]).key).not.toBe(
      stallDigest([stall(59, { ageHours: 25 })]).key,
    );
  });

  it("keeps the key stable for the same input", () => {
    expect(stallDigest([stall(59), stall(65)]).key).toBe(
      stallDigest([stall(59), stall(65)]).key,
    );
  });
});

describe("issueAlreadyRecords", () => {
  it("finds the marker it wrote", () => {
    const key = stallDigest([stall(59)]).key;
    expect(issueAlreadyRecords(`<!-- stalls:${key} -->\nbody`, key)).toBe(true);
  });

  it("is false for a different batch or for no description", () => {
    const key = stallDigest([stall(59)]).key;
    expect(issueAlreadyRecords(`<!-- stalls:${key} -->`, "other")).toBe(false);
    expect(issueAlreadyRecords(null, key)).toBe(false);
  });
});

describe("syncStallIssue", () => {
  it("creates one issue and mentions the members when none is open", async () => {
    const { api, calls } = fakeApi();
    const result = await syncStallIssue(api, OPTS, [stall(59)]);
    expect(result).toEqual({ action: "created", issueIid: 101 });
    expect(calls.created).toHaveLength(1);
    expect(calls.created[0]?.title).toContain("(1)");
    expect(calls.created[0]?.labels).toEqual(["kit::stalled-merges"]);
    expect(calls.created[0]?.description).toContain("@wsosnowski @someone-else");
    // The agent identity in the fixture must not survive into the line.
    expect(calls.created[0]?.description).not.toContain("@kit-developer");
    expect(calls.created[0]?.description).toContain("!59");
    expect(calls.notes).toHaveLength(0);
  });

  it("names nobody when the mention list is empty", async () => {
    const { api, calls } = fakeApi();
    await syncStallIssue(api, { ...OPTS, mentions: [] }, [stall(59)]);
    expect(calls.created[0]?.description).not.toContain("@");
  });

  it("comments when the same MR stalls for a different reason", async () => {
    const key = stallDigest([stall(59)]).key;
    const { api, calls } = fakeApi([
      { iid: 42, description: `<!-- stalls:${key} -->\nold body` },
    ]);
    const result = await syncStallIssue(api, OPTS, [
      stall(59, { reason: "pipeline" }),
    ]);
    expect(result).toEqual({ action: "commented", issueIid: 42 });
    expect(calls.notes).toHaveLength(1);
    expect(calls.notes[0]?.iid).toBe(42);
    expect(calls.notes[0]?.body).toContain("Run at 2026-10-24T05:00:00.000Z");
    expect(calls.notes[0]?.body).toContain("pipeline");
    // The description is the next run's comparison key, so it moves too.
    expect(calls.updates[0]?.body.description).toContain("pipeline");
  });

  it("does not comment twice for the same failure", async () => {
    const key = stallDigest([stall(59)]).key;
    const { api, calls } = fakeApi([{ iid: 42, description: `<!-- stalls:${key} -->` }]);
    const result = await syncStallIssue(api, OPTS, [stall(59)]);
    expect(result).toEqual({ action: "unchanged", issueIid: 42 });
    expect(calls.notes).toHaveLength(0);
    expect(calls.updates).toHaveLength(0);
  });

  it("comments when another MR joins the same issue", async () => {
    const key = stallDigest([stall(59)]).key;
    const { api, calls } = fakeApi([{ iid: 42, description: `<!-- stalls:${key} -->` }]);
    const result = await syncStallIssue(api, OPTS, [stall(59), stall(65)]);
    expect(result.action).toBe("commented");
    expect(calls.notes[0]?.body).toContain("2 approved merge request(s)");
  });

  it("closes the issue when a run comes back clean", async () => {
    const { api, calls } = fakeApi([{ iid: 42, description: "anything" }]);
    const result = await syncStallIssue(api, OPTS, []);
    expect(result).toEqual({ action: "closed", issueIid: 42 });
    expect(calls.updates).toEqual([{ iid: 42, body: { state_event: "close" } }]);
    expect(calls.created).toHaveLength(0);
  });

  it("does nothing on a clean run with no open issue", async () => {
    const { api, calls } = fakeApi();
    const result = await syncStallIssue(api, OPTS, []);
    expect(result).toEqual({ action: "none" });
    expect(calls.created).toHaveLength(0);
    expect(calls.updates).toHaveLength(0);
  });

  it("files a new issue after the old one was closed", async () => {
    // Only open issues are listed, so a closed one is invisible here; this is
    // the guarantee that a new failure does not reopen an old thread.
    const { api, calls } = fakeApi();
    const result = await syncStallIssue(api, OPTS, [stall(59)]);
    expect(result.action).toBe("created");
    expect(calls.notes).toHaveLength(0);
  });

  it("never mentions members again on a recurring failure", async () => {
    const key = stallDigest([stall(59)]).key;
    const { api, calls } = fakeApi([{ iid: 42, description: `<!-- stalls:${key} -->` }]);
    await syncStallIssue(api, OPTS, [stall(59, { ageHours: 721 })]);
    expect(calls.notes[0]?.body).not.toContain("@wsosnowski");
  });
});

describe("syncStallIssue error paths", () => {
  it("propagates a failed create so the job goes red", async () => {
    const { api } = fakeApi([], {
      createIssue: vi.fn().mockRejectedValue(new Error("create issue: 403")),
    });
    await expect(syncStallIssue(api, OPTS, [stall(59)])).rejects.toThrow(/403/);
  });
});

describe("marker shape", () => {
  it("keeps the comparison key on one line for several stalls", () => {
    // A multi-line key turns the description's HTML comment into a visible
    // paragraph and a broken tag; the live issue showed exactly that.
    const key = stallDigest([stall(59), stall(65)]).key;
    expect(key).not.toContain("\n");
    expect(key).toContain(" | ");
  });

  it("still separates different batches", () => {
    expect(stallDigest([stall(59), stall(65)]).key).not.toBe(
      stallDigest([stall(59)]).key,
    );
  });
});

describe("isMentionable", () => {
  it("keeps humans", () => {
    expect(isMentionable("wsosnowski")).toBe(true);
    expect(isMentionable("someone-else")).toBe(true);
  });

  it("drops agent identities: nothing wakes on an issue mention", () => {
    // relay/server.ts maps issue events to sync only, so a @kit-* here starts
    // no session — it just pushes the human's name off the line.
    expect(isMentionable("kit-developer")).toBe(false);
    expect(isMentionable("kit-steward")).toBe(false);
  });

  it("drops kit-relay, which is a bot and not an agent identity", () => {
    expect(isMentionable("kit-relay")).toBe(false);
  });

  it("drops access-token bots, which cannot read a notification", () => {
    expect(isMentionable("group_365_bot_1127881aa895c717af87862a9d5226c2")).toBe(false);
    expect(isMentionable("project_102_bot_abc123")).toBe(false);
  });

  it("leaves no mention line when only bots and agents are members", async () => {
    const { api, calls } = fakeApi();
    await syncStallIssue(
      api,
      {
        ...OPTS,
        mentions: ["group_365_bot_abc", "project_1_bot_def", "kit-developer", "kit-relay"],
      },
      [stall(59)],
    );
    expect(calls.created[0]?.description).not.toContain("@");
  });
});
