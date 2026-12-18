import { describe, expect, it, vi } from "vitest";
import type { StalledMerge } from "./approved-merge-latency.ts";
import {
  attemptsMarker,
  type RedriveAttempt,
} from "./stall-redrive.ts";
import {
  accountingLine,
  countedMarker,
  type CountedEvents,
  NAMED_COUNT_LIMIT,
  isMentionable,
  issueAlreadyRecords,
  lanesMarker,
  recordedScan,
  recordedScannedSet,
  scannedSetMarker,
  syncStallIssue,
  stallDigest,
  type StallIssueApi,
} from "./stall-issue.ts";
import type { UnstartedLane } from "./unstarted-lanes.ts";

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
  mentions: ["wsosnowski", "someone-else", "bot-developer"],
  labels: ["kit::stalled-merges"],
  // Required, not defaulted: a case that forgets to say how much it read would
  // otherwise silently exercise the closing path with no evidence behind it.
  scanned: 38,
  // What the approved-label read returned before the work-label filter, and how
  // many pages it walked: context a reader needs to tell a quiet night from a
  // narrow read.
  read: 200,
  pages: 2,
  // The approval-labelled set the scan read, and tonight's open listing with
  // each MR's labels: the inputs the close decision accounts for.
  scannedSet: [] as readonly number[],
  open: [] as readonly { iid: number; labels: readonly string[] }[],
  merged: { events: [], bounded: false, unreadable: false } as CountedEvents,
  closed: { events: [], bounded: false, unreadable: false } as CountedEvents,
  mergedWithStatus: [] as readonly number[],
  lanes: [] as UnstartedLane[],
  laneUnjudged: 0,
  attempts: [] as RedriveAttempt[],
};

/** A description recording a scan of `n` MRs at a fixed time. */
function recorded(n: number): string {
  return `<!-- stalls: -->\n<!-- lanes: -->\n<!-- attempts: -->\n` +
    `<!-- merged-with-status: -->\n` +
    `<!-- scanned:${n} at:2026-10-29T02:03:39Z -->\nold body`;
}

function lane(iid: number, overrides: Partial<UnstartedLane> = {}): UnstartedLane {
  return {
    iid,
    statusLabel: "status::ready-for-review",
    clockAt: "2026-10-23T08:00:00Z",
    role: "reviewer",
    ageHours: 18,
    ...overrides,
  };
}

/**
 * A count of `n` merge requests, numbered from `base`, at one fixed time.
 *
 * The event time is fixed because the sink only formats it: what a count means
 * is decided where the rows are read, and a fixture that moved the clock would
 * be testing the formatter's arithmetic rather than the guard's.
 */
function bunch(base: number, n: number): CountedEvents {
  return {
    events: Array.from({ length: n }, (_, i) => ({
      iid: base + i,
      at: "2026-11-28T13:50:18Z",
    })),
    bounded: false,
    unreadable: false,
  };
}

/** `n` merge events, iids from 100. */
function merges(n: number): CountedEvents {
  return bunch(100, n);
}

/** `n` close events, iids from 200, so they never collide with a merge's. */
function closes(n: number): CountedEvents {
  return bunch(200, n);
}

/** A description that records exactly these stalls, merged records and lanes. */
function described(
  stalled: StalledMerge[],
  mergedWithStatus: readonly number[] = [],
  lanes: UnstartedLane[] = [],
  attempts: RedriveAttempt[] = [],
  merged: CountedEvents = merges(0),
  closed: CountedEvents = closes(0),
  scannedSet: readonly number[] = [],
): string {
  return `<!-- stalls:${stallDigest(stalled).key} -->\n` +
    `${lanesMarker(lanes)}\n` +
    `${attemptsMarker(attempts)}\n` +
    `<!-- merged-with-status:${mergedWithStatus.join(",")} -->\n` +
    `${countedMarker(merged, closed)}\n` +
    `${scannedSetMarker(scannedSet)}\nold body`;
}

/** A description carrying a recorded approval-labelled set and its scan time. */
function recordedSet(
  iids: readonly number[],
  scanned: number = iids.length,
  at = "2026-12-12T02:03:52.361Z",
): string {
  return `<!-- stalls: -->\n<!-- lanes: -->\n<!-- attempts: -->\n` +
    `<!-- merged-with-status: -->\n${scannedSetMarker(iids)}\n` +
    `<!-- scanned:${scanned} at:${at} -->\nold body`;
}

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
    expect(
      issueAlreadyRecords(
        `<!-- stalls:${key} -->\n<!-- merged-with-status: -->\nbody`,
        key,
      ),
    ).toBe(true);
  });

  it("is false for a different batch or for no description", () => {
    const key = stallDigest([stall(59)]).key;
    expect(issueAlreadyRecords(`<!-- stalls:${key} -->`, "other")).toBe(false);
    expect(issueAlreadyRecords(null, key)).toBe(false);
  });

  it("is false when the lane list differs, same stalls and merged list or not", () => {
    const key = stallDigest([stall(59)]).key;
    const body = described([stall(59)], [], [lane(229)]);
    expect(issueAlreadyRecords(body, key, [], [lane(229)])).toBe(true);
    expect(issueAlreadyRecords(body, key, [], [lane(229, { ageHours: 19 })])).toBe(
      false,
    );
    expect(issueAlreadyRecords(body, key, [], [])).toBe(false);
    // A description from before the lane marker existed records no list at all.
    expect(
      issueAlreadyRecords(`<!-- stalls:${key} -->`, key, [], []),
    ).toBe(false);
  });

  it("is false when the merged-with-status list differs, same stalls or not", () => {
    const key = stallDigest([stall(59)]).key;
    const body = `<!-- stalls:${key} -->\n<!-- merged-with-status:133,137 -->`;
    expect(issueAlreadyRecords(body, key, [133, 137])).toBe(true);
    expect(issueAlreadyRecords(body, key, [133])).toBe(false);
    expect(issueAlreadyRecords(body, key, [])).toBe(false);
    // A description from before the marker existed records no list at all, so
    // it does not count as recording an empty one.
    expect(issueAlreadyRecords(`<!-- stalls:${key} -->`, key, [])).toBe(false);
    // Omitting the list means "stalls only", which is how the sink tells a
    // description-only hygiene update from a change worth a comment.
    expect(issueAlreadyRecords(body, key)).toBe(true);
  });
});

describe("recordedScan", () => {
  it("reads the scan marker and its timestamp", () => {
    expect(recordedScan(recorded(38))).toEqual({
      scanned: 38,
      at: "2026-10-29T02:03:39Z",
    });
  });

  it("is null without a marker, for an empty body, or for a malformed one", () => {
    expect(recordedScan("body only")).toBeNull();
    expect(recordedScan(null)).toBeNull();
    expect(recordedScan("<!-- scanned:many at:soon -->")).toBeNull();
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
    expect(calls.created[0]?.description).not.toContain("@bot-developer");
    expect(calls.created[0]?.description).toContain("!59");
    // The next run's guard reads its size from here.
    expect(calls.created[0]?.description).toContain(
      "<!-- scanned:38 at:2026-10-24T05:00:00.000Z -->",
    );
    // The read that produced the scan, on day one, not only after an update.
    expect(calls.created[0]?.description).toContain(
      "<!-- read:200 pages:2 merged:0 closed:0 -->",
    );
    expect(calls.notes).toHaveLength(0);
  });

  it("names nobody when the mention list is empty", async () => {
    const { api, calls } = fakeApi();
    await syncStallIssue(api, { ...OPTS, mentions: [] }, [stall(59)]);
    expect(calls.created[0]?.description).not.toContain("@");
  });

  it("comments when the same MR stalls for a different reason", async () => {
    const { api, calls } = fakeApi([
      { iid: 42, description: described([stall(59)]) },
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
    const { api, calls } = fakeApi([{ iid: 42, description: described([stall(59)]) }]);
    const result = await syncStallIssue(api, OPTS, [stall(59)]);
    expect(result).toEqual({ action: "unchanged", issueIid: 42 });
    expect(calls.notes).toHaveLength(0);
    expect(calls.updates).toHaveLength(0);
  });

  it("comments when another MR joins the same issue", async () => {
    const { api, calls } = fakeApi([{ iid: 42, description: described([stall(59)]) }]);
    const result = await syncStallIssue(api, OPTS, [stall(59), stall(65)]);
    expect(result.action).toBe("commented");
    expect(calls.notes[0]?.body).toContain("2 approved merge request(s)");
  });

  it("closes the issue when a clean scan covered the last recorded one", async () => {
    const { api, calls } = fakeApi([{ iid: 42, description: recorded(38) }]);
    const result = await syncStallIssue(api, OPTS, []);
    expect(result).toMatchObject({ action: "closed", issueIid: 42 });
    // The description moves with the close, so nothing it recorded is lost.
    expect(calls.updates[0]?.body.state_event).toBe("close");
    expect(calls.updates[0]?.body.description).toContain(
      "<!-- merged-with-status: -->",
    );
    expect(calls.created).toHaveLength(0);
  });

  it("closes nothing on the first clean run, however much it read, and writes the set", async () => {
    // A brand-new tracker records no scan, so no count can be "covered". The
    // body here says nothing stalled and the run read 100 MRs — still no close,
    // because there is no earlier read to compare against; the set it read is
    // written so the next night has a record.
    const { api, calls } = fakeApi([{ iid: 42, description: null }]);
    const result = await syncStallIssue(
      api,
      { ...OPTS, scanned: 100, scannedSet: [272, 283] },
      [],
    );
    expect(result.action).toBe("kept-open");
    expect(result.reason).toContain("no recorded scan");
    expect(calls.notes).toHaveLength(0);
    expect(calls.updates).toHaveLength(1);
    const body = String(calls.updates[0]?.body.description);
    expect(body).toContain("<!-- scanned-set:272,283 -->");
    expect(body).toContain("<!-- scanned:100 at:");
    expect(calls.updates[0]?.body).not.toHaveProperty("state_event");
  });

  it("keeps the issue open when the scan read less than the last one", async () => {
    // The 02:03 run: 15 read, 38 before it, nothing stalled. Closing here
    // throws away the only tracker on a read that could not look.
    const { api, calls } = fakeApi([{ iid: 42, description: recorded(38) }]);
    const result = await syncStallIssue(api, { ...OPTS, scanned: 15 }, []);
    expect(result.action).toBe("kept-open");
    expect(result.issueIid).toBe(42);
    expect(result.reason).toContain("15");
    expect(result.reason).toContain("38");
    expect(calls.updates).toHaveLength(0);
    expect(calls.notes).toHaveLength(0);
  });

  it("closes nothing on a first run, writes the set and comments nothing", async () => {
    const { api, calls } = fakeApi([{ iid: 42, description: "no marker here" }]);
    const result = await syncStallIssue(
      api,
      { ...OPTS, scannedSet: [272] },
      [],
    );
    expect(result.action).toBe("kept-open");
    expect(result.reason).toContain("no recorded scan");
    expect(calls.notes).toHaveLength(0);
    expect(calls.updates).toHaveLength(1);
    expect(String(calls.updates[0]?.body.description)).toContain(
      "<!-- scanned-set:272 -->",
    );
  });

  it("allows a drop the merges since the last scan explain", async () => {
    // 17 records the last scan, 2 merged since, 15 read: nothing unaccounted.
    const { api } = fakeApi([{ iid: 42, description: recorded(17) }]);
    const result = await syncStallIssue(
      api,
      { ...OPTS, scanned: 15, merged: merges(2) },
      [],
    );
    expect(result.action).toBe("closed");
  });

  it("keeps the issue open for a drop of one merge nobody can explain", async () => {
    const { api, calls } = fakeApi([{ iid: 42, description: recorded(16) }]);
    const result = await syncStallIssue(
      api,
      { ...OPTS, scanned: 15, merged: merges(0) },
      [],
    );
    expect(result.action).toBe("kept-open");
    expect(calls.updates).toHaveLength(0);
  });

  it("closes when closures explain the drop merges leave", async () => {
    // Fifteen recorded, nothing open, and fifteen events left the listing: nine
    // merges and six closures. Merges alone leave a floor of six, which is why
    // the tracker stayed open for a backlog people had cleared.
    const { api, calls } = fakeApi([{ iid: 5, description: recorded(15) }]);
    const result = await syncStallIssue(
      api,
      { ...OPTS, scanned: 0, merged: merges(9), closed: closes(6) },
      [],
    );
    expect(result.action).toBe("closed");
    const body = String(calls.updates[0]?.body.description);
    expect(body).toContain("<!-- read:200 pages:2 merged:9 closed:6 -->");
    expect(body).toContain("Since the last scan: 9 merged, 6 closed.");
  });

  it("keeps the issue open when project-wide events outnumber the recorded set", async () => {
    // The counts no longer decide the close: a burst outside the approval set
    // is accounted for by the recorded set alone. One recorded iid named by one
    // merge event closes even with ten unrelated merges and closes beside it.
    const { api, calls } = fakeApi([
      { iid: 6, description: recordedSet([272]) },
    ]);
    const unrelated = {
      events: Array.from({ length: 10 }, (_, i) => ({
        iid: 900 + i,
        at: "2026-12-13T01:00:00Z",
      })),
      bounded: false,
      unreadable: false,
    };
    const result = await syncStallIssue(
      api,
      { ...OPTS, scanned: 1, scannedSet: [272], merged: unrelated, closed: unrelated },
      [],
    );
    expect(result.action).toBe("closed");
    expect(calls.updates[0]?.body.state_event).toBe("close");
    expect(String(calls.updates[0]?.body.description)).toContain("merged:10 closed:10");
  });

  it("keeps the issue open when the two counts still do not explain the drop", async () => {
    // Five merges and five closures name ten distinct merge requests; the
    // legacy drop of fifteen leaves five uncovered, and the reason names it.
    const { api, calls } = fakeApi([{ iid: 5, description: recorded(15) }]);
    const result = await syncStallIssue(
      api,
      { ...OPTS, scanned: 0, merged: merges(5), closed: closes(5) },
      [],
    );
    expect(result.action).toBe("kept-open");
    expect(result.reason).toContain("legacy drop of 15");
    expect(result.reason).toContain("5 uncovered");
    expect(calls.updates).toHaveLength(0);
  });

  it("reads a description written before closures were counted, and subtracts the rest", async () => {
    // A description written before closures were counted records the same
    // scan it always did: the guard reads it, and ignores the absent count.
    const legacy =
      `<!-- stalls: -->\n<!-- read:12 pages:1 -->\n` +
      `<!-- scanned:3 at:2026-11-10T02:03:40.594Z -->\nold body`;
    expect(recordedScan(legacy)).toEqual({
      scanned: 3,
      at: "2026-11-10T02:03:40.594Z",
    });
    const { api } = fakeApi([{ iid: 5, description: legacy }]);
    const result = await syncStallIssue(
      api,
      { ...OPTS, scanned: 0, merged: merges(1), closed: closes(2) },
      [],
    );
    expect(result.action).toBe("closed");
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

  it("names the merge requests behind the counts, in the marker and the body", async () => {
    const { api, calls } = fakeApi();
    await syncStallIssue(api, {
      ...OPTS,
      merged: {
        events: [
          { iid: 265, at: "2026-11-28T13:50:18.000Z" },
          { iid: 268, at: "2026-12-01T09:12:03.000Z" },
        ],
        bounded: false,
        unreadable: false,
      },
      closed: {
        events: [{ iid: 410, at: "2026-12-08T09:00:00.000Z" }],
        bounded: false,
        unreadable: false,
      },
    }, [stall(59)]);
    const body = String(calls.created[0]?.description);
    // A reader checks the tally from the issue: the marker is the record, the
    // sentence is what they read.
    expect(body).toContain(
      "<!-- counted:merged:265@2026-11-28T13:50:18.000Z | merged:268@2026-12-01T09:12:03.000Z | closed:410@2026-12-08T09:00:00.000Z -->",
    );
    expect(body).toContain(
      "Merged inside the window: !265 at 2026-11-28T13:50:18.000Z, !268 at 2026-12-01T09:12:03.000Z.",
    );
    expect(body).toContain("Closed inside the window: !410 at 2026-12-08T09:00:00.000Z.");
  });

  it("names the first twenty and leaves the rest to the count", async () => {
    // The number is printed beside the names, so a busy night does not need a
    // hundred names to keep the tally checkable — or a marker tens of
    // kilobytes long.
    const { api, calls } = fakeApi();
    await syncStallIssue(api, {
      ...OPTS,
      merged: merges(NAMED_COUNT_LIMIT + 5),
    }, [stall(59)]);
    const body = String(calls.created[0]?.description);
    expect(body).toContain("!100 at 2026-11-28T13:50:18Z");
    expect(body).toContain("!119 at 2026-11-28T13:50:18Z");
    expect(body).not.toContain("!120");
    expect(body).toContain(", and 5 more");
    // The key keeps the total, so two nights whose tails differ still compare
    // as different descriptions.
    expect(body).toContain("merged:5-more");
    expect(body).toContain("Since the last scan: 25 merged, 0 closed.");
  });

  it("prints a bounded count with a plus and says it is a lower bound", async () => {
    const { api, calls } = fakeApi();
    await syncStallIssue(api, {
      ...OPTS,
      merged: { events: merges(4).events, bounded: true, unreadable: false },
    }, [stall(59)]);
    const body = String(calls.created[0]?.description);
    expect(body).toContain("merged:4+ closed:0");
    expect(body).toContain("Since the last scan: 4+ merged, 0 closed.");
    expect(body).toContain("(a lower bound: the read stopped at its page budget)");
  });

  it("prints an unreadable count as a question, not as a quiet zero", async () => {
    // The number still subtracts nothing, but the description must not claim a
    // night nobody merged when the read never happened.
    const { api, calls } = fakeApi();
    await syncStallIssue(api, {
      ...OPTS,
      merged: { events: [], bounded: false, unreadable: true },
    }, [stall(59)]);
    const body = String(calls.created[0]?.description);
    expect(body).toContain("merged:? closed:0");
    expect(body).toContain("Since the last scan: ? merged, 0 closed.");
  });

  it("moves the description without a comment when only the counted merges changed", async () => {
    // The names are hygiene like the merged-with-status list: the thread is news
    // about findings, and a merge nobody was waiting on is not a finding.
    const { api, calls } = fakeApi([
      { iid: 42, description: described([stall(59)], [], [], [], merges(0)) },
    ]);
    const result = await syncStallIssue(api, {
      ...OPTS,
      merged: {
        events: [{ iid: 265, at: "2026-11-28T13:50:18.000Z" }],
        bounded: false,
        unreadable: false,
      },
    }, [stall(59)]);
    expect(result).toEqual({ action: "unchanged", issueIid: 42 });
    expect(calls.notes).toHaveLength(0);
    expect(String(calls.updates[0]?.body.description)).toContain(
      "merged:265@2026-11-28T13:50:18.000Z",
    );
  });
});

describe("the close decision accounts for a recorded set", () => {
  const MERGE_272: CountedEvents = {
    events: [{ iid: 272, at: "2026-12-12T06:51:44Z" }],
    bounded: false,
    unreadable: false,
  };

  it("closes on a recorded set whose iid a merge event names, keeping its merge time", async () => {
    const { api, calls } = fakeApi([
      { iid: 6, description: recordedSet([272]) },
    ]);
    const result = await syncStallIssue(
      api,
      { ...OPTS, scanned: 0, scannedSet: [], merged: MERGE_272 },
      [],
    );
    expect(result.action).toBe("closed");
    expect(result.accounting).toEqual({
      mode: "set",
      recorded: [272],
      legacyDrop: null,
      accounted: [{ iid: 272, exit: "merged" }],
      unexplained: [],
      complete: true,
    });
    const body = String(calls.updates[0]?.body.description);
    expect(calls.updates[0]?.body.state_event).toBe("close");
    expect(body).toContain("<!-- counted:merged:272@2026-12-12T06:51:44Z -->");
    expect(body).toContain(
      "Merged inside the window: !272 at 2026-12-12T06:51:44Z.",
    );
    expect(body).toContain("<!-- scanned-set: -->");
  });

  it("reconciles tonight's legacy description in one night and writes the set", async () => {
    // The 2026-12-12 night as it happened: scanned:1, an empty read, and the
    // merge events that cleared the backlog naming 272 through 303.
    const { api, calls } = fakeApi([
      { iid: 6, description: recorded(1) },
    ]);
    const cleared: CountedEvents = {
      events: Array.from({ length: 32 }, (_, i) => ({
        iid: 272 + i,
        at: "2026-12-12T06:51:44Z",
      })),
      bounded: false,
      unreadable: false,
    };
    const result = await syncStallIssue(
      api,
      { ...OPTS, scanned: 0, scannedSet: [], merged: cleared },
      [],
    );
    expect(result.action).toBe("closed");
    expect(result.accounting?.mode).toBe("legacy");
    expect(result.accounting?.legacyDrop).toEqual({
      from: 1,
      to: 0,
      needed: 1,
      named: 32,
      uncovered: 0,
    });
    expect(result.accounting?.accounted).toEqual([
      { iid: 272, exit: "legacy-drop" },
    ]);
    const body = String(calls.updates[0]?.body.description);
    expect(body).toContain("<!-- scanned-set: -->");
    expect(body).toContain("<!-- scanned:0 at:");
    expect(body).toContain("merged:32 closed:0");
  });

  it("keeps the tracker open and names every unexplained iid on a failed read", async () => {
    const { api, calls } = fakeApi([
      { iid: 6, description: recordedSet([272, 283]) },
    ]);
    const result = await syncStallIssue(
      api,
      { ...OPTS, scanned: 0, scannedSet: [] },
      [],
    );
    expect(result.action).toBe("kept-open");
    expect(result.reason).toContain("!272");
    expect(result.reason).toContain("!283");
    expect(result.accounting?.unexplained).toEqual([272, 283]);
    // The marker stays where it was: the same record is judged next night.
    expect(calls.updates).toHaveLength(0);
    expect(calls.notes).toHaveLength(0);
  });

  it("closes when a recorded iid is still open without an approval label", async () => {
    const { api, calls } = fakeApi([
      { iid: 6, description: recordedSet([272]) },
    ]);
    const result = await syncStallIssue(
      api,
      {
        ...OPTS,
        scanned: 0,
        scannedSet: [],
        open: [{ iid: 272, labels: ["status::changes-requested"] }],
      },
      [],
    );
    expect(result.action).toBe("closed");
    expect(result.accounting?.accounted).toEqual([
      { iid: 272, exit: "open-unlabelled" },
    ]);
    expect(calls.updates[0]?.body.state_event).toBe("close");
  });

  it("does not close when the open listing still carries the approval label", async () => {
    // An approved MR that is open but missing from tonight's approval read is
    // a broken read, not an exit: the listing shows the label it still has.
    const { api, calls } = fakeApi([
      { iid: 6, description: recordedSet([272]) },
    ]);
    const result = await syncStallIssue(
      api,
      {
        ...OPTS,
        scanned: 0,
        scannedSet: [],
        open: [{ iid: 272, labels: ["kit::task", "status::deploy-approved"] }],
      },
      [],
    );
    expect(result.action).toBe("kept-open");
    expect(result.reason).toContain("!272");
    expect(calls.updates).toHaveLength(0);
  });

  it("accounts for nothing from a bounded or unreadable event read, and keeps the marker", async () => {
    const boundedMerge: CountedEvents = {
      events: [{ iid: 272, at: "2026-12-12T06:51:44Z" }],
      bounded: true,
      unreadable: false,
    };
    const unreadableMerge: CountedEvents = {
      events: [],
      bounded: false,
      unreadable: true,
    };
    for (const merged of [boundedMerge, unreadableMerge]) {
      const { api, calls } = fakeApi([
        { iid: 6, description: recordedSet([272]) },
      ]);
      const result = await syncStallIssue(
        api,
        { ...OPTS, scanned: 0, scannedSet: [], merged },
        [],
      );
      expect(result.action).toBe("kept-open");
      expect(result.reason).toContain("!272");
      expect(result.accounting?.unexplained).toEqual([272]);
      expect(calls.updates).toHaveLength(0);
      expect(calls.notes).toHaveLength(0);
    }
  });

  it("keeps the tracker open when a bounded read cannot cover a legacy drop", async () => {
    const { api, calls } = fakeApi([
      { iid: 5, description: recorded(3) },
    ]);
    const result = await syncStallIssue(
      api,
      {
        ...OPTS,
        scanned: 0,
        merged: {
          events: [
            { iid: 100, at: "2026-12-12T06:51:44Z" },
            { iid: 101, at: "2026-12-12T06:51:44Z" },
            { iid: 102, at: "2026-12-12T06:51:44Z" },
          ],
          bounded: true,
          unreadable: false,
        },
      },
      [],
    );
    expect(result.action).toBe("kept-open");
    expect(result.reason).toContain("legacy drop of 3");
    expect(result.reason).toContain("3 uncovered");
    expect(calls.updates).toHaveLength(0);
  });

  it("keeps the tracker open when one event covers only part of a legacy drop", async () => {
    const { api, calls } = fakeApi([
      { iid: 5, description: recorded(3) },
    ]);
    const result = await syncStallIssue(
      api,
      { ...OPTS, scanned: 0, merged: merges(1) },
      [],
    );
    expect(result.action).toBe("kept-open");
    expect(result.reason).toContain("legacy drop of 3");
    expect(result.reason).toContain("2 uncovered");
    expect(calls.updates).toHaveLength(0);
  });

  it("judges a description carrying both markers by the set marker", async () => {
    const disagreeing =
      `<!-- stalls: -->\n<!-- scanned-set:272 -->\n` +
      `<!-- scanned:5 at:2026-12-12T02:03:52.361Z -->\nold body`;
    const { api } = fakeApi([{ iid: 6, description: disagreeing }]);
    // The `scanned:` count says five disappeared, but the set marker is the
    // record: 272 is in tonight's read, so the tracker closes.
    const result = await syncStallIssue(
      api,
      { ...OPTS, scanned: 1, scannedSet: [272] },
      [],
    );
    expect(result.action).toBe("closed");
    expect(result.accounting?.recorded).toEqual([272]);
  });

  it("writes a set larger than the event-name limit intact and reads it back", async () => {
    const big = Array.from({ length: NAMED_COUNT_LIMIT + 5 }, (_, i) => 500 + i);
    const { api, calls } = fakeApi([
      { iid: 6, description: recordedSet([]) },
    ]);
    await syncStallIssue(
      api,
      { ...OPTS, scanned: big.length, scannedSet: big },
      [],
    );
    const body = String(calls.updates[0]?.body.description);
    expect(body).toContain(scannedSetMarker(big));
    expect(body.split("<!-- scanned-set:").length - 1).toBe(1);
    expect(recordedScannedSet(body)).toEqual(big);
    // The next clean night accounts for every recorded iid and closes.
    const next = fakeApi([{ iid: 6, description: body }]);
    const result = await syncStallIssue(
      next.api,
      { ...OPTS, scanned: big.length, scannedSet: big },
      [],
    );
    expect(result.action).toBe("closed");
    expect(result.accounting?.complete).toBe(true);
  });

  it("prints one accounting line naming the recorded set, exits and unexplained iids", async () => {
    const { api } = fakeApi([{ iid: 6, description: recordedSet([272, 283, 290]) }]);
    const result = await syncStallIssue(
      api,
      {
        ...OPTS,
        scanned: 0,
        scannedSet: [],
        merged: MERGE_272,
        closed: {
          events: [{ iid: 283, at: "2026-12-12T09:00:00Z" }],
          bounded: false,
          unreadable: false,
        },
        open: [{ iid: 290, labels: ["status::changes-requested"] }],
      },
      [],
    );
    const line = accountingLine(result.accounting!);
    expect(line).toBe(
      "close-accounting: recorded=272,283,290 exits=272:merged,283:closed,290:open-unlabelled unexplained=-",
    );
    expect(line.split("\n")).toHaveLength(1);
  });

  it("names the legacy drop in the accounting line", async () => {
    const { api } = fakeApi([{ iid: 5, description: recorded(3) }]);
    const result = await syncStallIssue(
      api,
      { ...OPTS, scanned: 0, merged: merges(1) },
      [],
    );
    expect(accountingLine(result.accounting!)).toBe(
      "close-accounting: recorded=legacy(3->0) exits=100:legacy-drop unexplained=- uncovered=2",
    );
  });
});

describe("syncStallIssue read context", () => {
  it("keeps the read line when a run rewrites an unchanged-but-stale description", async () => {
    const key = stallDigest([stall(59)]).key;
    const { api, calls } = fakeApi([{ iid: 42, description: `<!-- stalls:${key} -->` }]);
    await syncStallIssue(api, { ...OPTS, read: 4, pages: 1 }, [
      stall(59, { ageHours: 25 }),
    ]);
    const rewritten = String(calls.updates[0]?.body.description);
    expect(rewritten).toContain(
      "<!-- read:4 pages:1 merged:0 closed:0 -->",
    );
    expect(calls.notes[0]?.body).toContain("(read=4 pages=1)");
  });

  it("does not compare the read count: same stalls with a new read count stays unchanged", async () => {
    // The read is context a human reads, not evidence a human acts on: a night
    // where only the read count moved must not ping anybody.
    const { api, calls } = fakeApi([
      {
        iid: 42,
        description: `${described([stall(59)])}\n<!-- read:4 pages:1 -->\n` +
          `<!-- scanned:4 at:2026-10-29T02:03:39Z -->`,
      },
    ]);
    const result = await syncStallIssue(api, { ...OPTS, read: 12, pages: 3 }, [stall(59)]);
    expect(result.action).toBe("unchanged");
    expect(calls.notes).toHaveLength(0);
    expect(calls.updates).toHaveLength(0);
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

describe("merged with a status label", () => {
  const MERGED = [133, 137] as const;

  it("renders the section and its own marker beside the stall key", async () => {
    const { api, calls } = fakeApi();
    await syncStallIssue(api, { ...OPTS, mergedWithStatus: MERGED }, [
      stall(59),
    ]);
    const body = calls.created[0]?.description ?? "";
    expect(body).toContain("<!-- merged-with-status:133,137 -->");
    expect(body).toContain("Merged with an open status label:");
    expect(body).toContain("- !133");
    expect(body).toContain("- !137");
    // The stall key stays the stalls: hygiene must not enter it.
    expect(body).toContain(`<!-- stalls:${stallDigest([stall(59)]).key} -->`);
  });

  it("leaves the section out when nothing escaped", async () => {
    const { api, calls } = fakeApi();
    await syncStallIssue(api, OPTS, [stall(59)]);
    const body = calls.created[0]?.description ?? "";
    expect(body).toContain("<!-- merged-with-status: -->");
    expect(body).not.toContain("Merged with an open status label:");
  });

  it("rewrites a description whose stalls match but whose merged list differs", async () => {
    const { api, calls } = fakeApi([
      { iid: 42, description: described([stall(59)], [133]) },
    ]);
    const result = await syncStallIssue(api, { ...OPTS, mergedWithStatus: MERGED }, [
      stall(59),
    ]);
    // The description follows; the thread is told nothing about hygiene.
    expect(result).toEqual({ action: "unchanged", issueIid: 42 });
    expect(calls.notes).toHaveLength(0);
    expect(calls.updates).toHaveLength(1);
    expect(calls.updates[0]?.body.description).toContain(
      "<!-- merged-with-status:133,137 -->",
    );
  });

  it("still comments when the stalls change too", async () => {
    const { api, calls } = fakeApi([
      { iid: 42, description: described([stall(59)], [133]) },
    ]);
    const result = await syncStallIssue(
      api,
      { ...OPTS, mergedWithStatus: MERGED },
      [stall(59), stall(65)],
    );
    expect(result.action).toBe("commented");
    expect(calls.notes).toHaveLength(1);
    expect(calls.updates[0]?.body.description).toContain("- !137");
  });

  it("closes past a merged list while recording it", async () => {
    const { api, calls } = fakeApi([{ iid: 42, description: recorded(38) }]);
    const result = await syncStallIssue(
      api,
      { ...OPTS, mergedWithStatus: MERGED },
      [],
    );
    expect(result.action).toBe("closed");
    expect(calls.updates).toHaveLength(1);
    expect(calls.updates[0]?.body.state_event).toBe("close");
    expect(calls.updates[0]?.body.description).toContain("- !133");
  });
});

describe("isMentionable", () => {
  it("keeps humans", () => {
    expect(isMentionable("wsosnowski")).toBe(true);
    expect(isMentionable("someone-else")).toBe(true);
  });

  it("drops agent identities: nothing wakes on an issue mention", () => {
    // relay/server.ts maps issue events to sync only, so a @bot-* here starts
    // no session — it just pushes the human's name off the line.
    expect(isMentionable("bot-developer")).toBe(false);
    expect(isMentionable("bot-steward")).toBe(false);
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
        mentions: ["group_365_bot_abc", "project_1_bot_def", "bot-developer", "kit-relay"],
      },
      [stall(59)],
    );
    expect(calls.created[0]?.description).not.toContain("@");
  });
});

describe("the lane that never started", () => {
  it("renders its own section and marker beside the stall key", async () => {
    const { api, calls } = fakeApi();
    await syncStallIssue(api, { ...OPTS, lanes: [lane(229)] }, [stall(59)]);
    const body = calls.created[0]?.description ?? "";
    expect(body).toContain("<!-- lanes:229:status::ready-for-review:reviewer:18 -->");
    expect(body).toContain("Waiting on a role that never ran:");
    expect(body).toContain("- !229 `status::ready-for-review` reviewer 18h");
    // Two questions, two markers: the stall key never carries a lane.
    expect(body).toContain(`<!-- stalls:${stallDigest([stall(59)]).key} -->`);
    expect(body).toContain("<!-- lanes:229");
  });

  it("leaves the section out when no lane is waiting", async () => {
    const { api, calls } = fakeApi();
    await syncStallIssue(api, OPTS, [stall(59)]);
    const body = calls.created[0]?.description ?? "";
    expect(body).toContain("<!-- lanes: -->");
    expect(body).not.toContain("Waiting on a role that never ran:");
  });

  it("opens the tracker on a lane finding with no approval finding", async () => {
    // The other direction of the close condition: the approval question is
    // clean and the lane question is not, so the issue must exist.
    const { api, calls } = fakeApi();
    const result = await syncStallIssue(api, { ...OPTS, lanes: [lane(229)] }, []);
    expect(result).toEqual({ action: "created", issueIid: 101 });
    expect(calls.created[0]?.title).toContain("(1)");
    expect(calls.created[0]?.description).toContain("!229");
  });

  it("keeps the tracker open on a lane finding with no approval finding", async () => {
    const { api, calls } = fakeApi([
      { iid: 42, description: recorded(38) },
    ]);
    const result = await syncStallIssue(api, { ...OPTS, lanes: [lane(229)] }, []);
    expect(result.action).not.toBe("closed");
    expect(calls.notes).toHaveLength(1);
    expect(calls.notes[0]?.body).toContain("1 work merge request(s)");
    expect(calls.notes[0]?.body).toContain("!229");
  });

  it("keeps the tracker open on an approval finding with no lane finding", async () => {
    const { api, calls } = fakeApi([
      { iid: 42, description: recorded(38) },
    ]);
    const result = await syncStallIssue(api, OPTS, [stall(59)]);
    expect(result.action).toBe("commented");
    expect(calls.notes).toHaveLength(1);
  });

  it("closes only when both questions are clean", async () => {
    const { api } = fakeApi([{ iid: 42, description: recorded(38) }]);
    const result = await syncStallIssue(api, OPTS, []);
    expect(result.action).toBe("closed");
  });

  it("does not close while a lane candidate is unjudged, and still advances the set", async () => {
    // A read that could not judge one merge request must not report itself as a
    // clean night. Silent: the CI trace carries the count. The accounting
    // completed, so the description records tonight's set, attempts and merged
    // list rather than freezing on the old record until a stall rewrites it.
    const { api, calls } = fakeApi([
      { iid: 42, description: recordedSet([272]) },
    ]);
    const merged: CountedEvents = {
      events: [{ iid: 290, at: "2026-12-13T01:12:44.311Z" }],
      bounded: false,
      unreadable: false,
    };
    const result = await syncStallIssue(
      api,
      {
        ...OPTS,
        scanned: 1,
        scannedSet: [272],
        merged,
        laneUnjudged: 1,
        attempts: [{
          iid: 244,
          role: "developer",
          statusLabel: "status::ready",
          clockAt: "2026-11-21T02:13:32.000Z",
          night: "2026-12-13",
          outcome: "sent",
        }],
      },
      [],
    );
    expect(result).toEqual({
      action: "kept-open",
      issueIid: 42,
      reason: expect.stringContaining("1 lane candidate(s) unjudged"),
      accounting: expect.objectContaining({ mode: "set", complete: true }),
    });
    expect(calls.notes).toHaveLength(0);
    expect(calls.updates).toHaveLength(1);
    const body = String(calls.updates[0]?.body.description);
    expect(calls.updates[0]?.body).not.toHaveProperty("state_event");
    expect(body).toContain("<!-- scanned-set:272 -->");
    expect(body).toContain("<!-- attempts:244,developer,status::ready,");
    expect(body).toContain("merged:290@2026-12-13T01:12:44.311Z");
  });

  it("comments once when a lane joins the issue", async () => {
    const { api, calls } = fakeApi([
      { iid: 42, description: described([stall(59)]) },
    ]);
    const result = await syncStallIssue(
      api,
      { ...OPTS, lanes: [lane(229)] },
      [stall(59)],
    );
    expect(result.action).toBe("commented");
    expect(calls.notes).toHaveLength(1);
    expect(calls.updates[0]?.body.description).toContain("!229");
  });

  it("does not comment twice for the same lane", async () => {
    const { api, calls } = fakeApi([
      { iid: 42, description: described([stall(59)], [], [lane(229)]) },
    ]);
    const result = await syncStallIssue(
      api,
      { ...OPTS, lanes: [lane(229)] },
      [stall(59)],
    );
    expect(result).toEqual({ action: "unchanged", issueIid: 42 });
    expect(calls.notes).toHaveLength(0);
    expect(calls.updates).toHaveLength(0);
  });

  it("comments when the same lane gets older", async () => {
    const { api, calls } = fakeApi([
      { iid: 42, description: described([stall(59)], [], [lane(229)]) },
    ]);
    const result = await syncStallIssue(
      api,
      { ...OPTS, lanes: [lane(229, { ageHours: 42 })] },
      [stall(59)],
    );
    expect(result.action).toBe("commented");
    expect(calls.notes[0]?.body).toContain("42h");
  });

  it("writes the lane marker into a description that predates it, silently", async () => {
    // The cost of the first run after this ships: the description gains the
    // marker and the thread is told nothing, exactly like the merged list.
    const key = stallDigest([stall(59)]).key;
    const legacy = `<!-- stalls:${key} -->\n<!-- merged-with-status: -->\nold body`;
    const { api, calls } = fakeApi([{ iid: 42, description: legacy }]);
    const result = await syncStallIssue(api, OPTS, [stall(59)]);
    expect(result).toEqual({ action: "unchanged", issueIid: 42 });
    expect(calls.notes).toHaveLength(0);
    expect(calls.updates).toHaveLength(1);
    expect(calls.updates[0]?.body.description).toContain("<!-- lanes: -->");
  });

  it("comments a lane finding into a description that predates the marker", async () => {
    // A lane nobody has been told about is news even on the first run after
    // the marker shipped.
    const key = stallDigest([stall(59)]).key;
    const legacy = `<!-- stalls:${key} -->\n<!-- merged-with-status: -->\nold body`;
    const { api, calls } = fakeApi([{ iid: 42, description: legacy }]);
    const result = await syncStallIssue(
      api,
      { ...OPTS, lanes: [lane(229)] },
      [stall(59)],
    );
    expect(result.action).toBe("commented");
    expect(calls.notes[0]?.body).toContain("!229");
  });

  it("keeps an already-open tracker's title", async () => {
    // Renaming somebody's thread is not this job's business; only a new issue
    // carries the heading that names both questions.
    const { api, calls } = fakeApi([
      { iid: 42, description: recorded(38) },
    ]);
    await syncStallIssue(api, { ...OPTS, lanes: [lane(229)] }, []);
    expect(calls.created).toHaveLength(0);
    expect(calls.updates.every((u) => !("title" in u.body))).toBe(true);
  });
});

describe("the nightly re-drive ledger", () => {
  function attempt(
    overrides: Partial<RedriveAttempt> = {},
  ): RedriveAttempt {
    return {
      iid: 244,
      role: "developer",
      statusLabel: "status::ready",
      clockAt: "2026-11-21T02:13:32.000Z",
      night: "2026-11-24",
      outcome: "sent",
      ...overrides,
    };
  }

  it("renders its own marker and section beside the lane list", async () => {
    const { api, calls } = fakeApi();
    await syncStallIssue(
      api,
      { ...OPTS, lanes: [lane(229)], attempts: [attempt()] },
      [stall(59)],
    );
    const body = calls.created[0]?.description ?? "";
    expect(body).toContain("<!-- attempts:244,developer,status::ready,");
    expect(body).toContain("2026-11-21T02:13:32.000Z,2026-11-24,sent");
    expect(body).toContain("Nightly re-drive:");
    expect(body).toContain(
      "- !244 `status::ready` developer set 2026-11-21T02:13:32.000Z, 2026-11-24: sent",
    );
    // A change in the ledger is not a change in the findings.
    expect(body).toContain(`<!-- stalls:${stallDigest([stall(59)]).key} -->`);
    expect(body).toContain("<!-- lanes:229:");
  });

  it("rewrites the description and adds no comment when only the ledger moves", async () => {
    // Two nights with identical findings: the first drove, the second
    // escalates. The thread is told nothing, because nothing it reports changed.
    const { api, calls } = fakeApi([
      {
        iid: 42,
        description: `${described([stall(59)], [], [lane(229)])}\n` +
          `${attemptsMarker([
            attempt({
              iid: 229,
              role: "reviewer",
              statusLabel: "status::ready-for-review",
              clockAt: "2026-10-23T08:00:00Z",
              night: "2026-11-23",
            }),
          ])}`,
      },
    ]);
    const result = await syncStallIssue(
      api,
      {
        ...OPTS,
        lanes: [lane(229)],
        attempts: [
          attempt({
            iid: 229,
            role: "reviewer",
            statusLabel: "status::ready-for-review",
            clockAt: "2026-10-23T08:00:00Z",
            outcome: "escalated",
          }),
        ],
      },
      [stall(59)],
    );
    expect(result.action).toBe("unchanged");
    expect(calls.notes).toHaveLength(0);
    expect(calls.updates).toHaveLength(1);
    expect(String(calls.updates[0]?.body.description)).toContain(
      "2026-11-24,escalated",
    );
  });

  it("reads a description written before this shipped as no attempts and writes the marker silently", async () => {
    const key = stallDigest([stall(59)]).key;
    const legacy = `<!-- stalls:${key} -->\n<!-- lanes: -->\n` +
      `<!-- merged-with-status: -->\nold body`;
    const { api, calls } = fakeApi([{ iid: 42, description: legacy }]);
    const result = await syncStallIssue(api, OPTS, [stall(59)]);
    expect(result).toEqual({ action: "unchanged", issueIid: 42 });
    expect(calls.notes).toHaveLength(0);
    expect(String(calls.updates[0]?.body.description)).toContain(
      "<!-- attempts: -->",
    );
  });

  it("files the reason it could not act beside the findings", async () => {
    const { api, calls } = fakeApi();
    await syncStallIssue(
      api,
      {
        ...OPTS,
        lanes: [lane(229)],
        redriveCannotAct: "KIT_WEBHOOK_TOKEN unset",
      },
      [stall(59)],
    );
    const body = calls.created[0]?.description ?? "";
    expect(body).toContain("Nightly re-drive: cannot act (KIT_WEBHOOK_TOKEN unset).");
  });
});
