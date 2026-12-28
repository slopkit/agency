import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentWork } from "../src/relay/types.ts";
import type {
  WakeMarkerOutcome,
  WakeMarkerPlan,
} from "../src/relay/wake-markers.ts";
import {
  notifyDispatchFailure,
  resetFailureNotes,
  scheduleSilenceCheck,
  type WakeSilenceOptions,
} from "./wake-silence.ts";

/** A recorded ❌ cast, so a test can read the plan the relay built. */
function markerRecorder() {
  return vi.fn(
    async (_plan: WakeMarkerPlan): Promise<WakeMarkerOutcome> => "cast",
  );
}

/** One developer wake on !3. Small on purpose: the rule reads nothing else. */
const wake: AgentWork = {
  projectId: "42",
  mrIid: 3,
  mrId: 1001,
  role: "developer",
  message: "please deepen auth",
  reason: "human_note",
  mode: "agent",
};

/** The rule's inputs, with only what a case exercises overridden. */
function silenceOptions(
  overrides: Partial<WakeSilenceOptions> = {},
): WakeSilenceOptions {
  return {
    work: wake,
    sessionName: "agency-42-3-developer",
    readSession: async () => null,
    createReadyTimeoutMs: 90_000,
    // A case that names no marker must still not reach GitLab: the real
    // castWakeMarker awards over the network whenever a KIT_TOKEN_* is set, as
    // it is in CI, and that round trip timed out a case under the 5s default.
    castMarker: markerRecorder(),
    ...overrides,
  };
}

/** Collect the background checks a case starts, so its assertions can await. */
function collected(): {
  tasks: Promise<void>[];
  schedule: (task: () => Promise<void>) => void;
} {
  const tasks: Promise<void>[] = [];
  return {
    tasks,
    schedule: (task) => {
      tasks.push(task());
    },
  };
}

describe("the undelivered-wake report", () => {
  // The registry is process state: every case starts from a clear one.
  beforeEach(() => resetFailureNotes());

  it("notes the MR for a wake nothing delivered", async () => {
    const notifyFailure = vi.fn(async () => undefined);
    const castMarker = markerRecorder();
    await notifyDispatchFailure(
      silenceOptions({
        work: { ...wake, noteId: 9001 },
        notifyFailure,
        castMarker,
      }),
      "Rig 502",
      undefined,
      { undelivered: true },
    );
    expect(notifyFailure).toHaveBeenCalledTimes(1);
    expect(notifyFailure).toHaveBeenCalledWith({
      projectId: "42",
      mrIid: 3,
      role: "developer",
      message: "Dispatch to developer failed: Rig 502",
    });
    // ❌ lands on the comment that carried the wake, not the MR.
    expect(castMarker).toHaveBeenCalledTimes(1);
    expect(castMarker.mock.calls[0]?.[0]).toMatchObject({
      moment: "failed",
      role: "developer",
      mrIid: 3,
      target: { kind: "comment", noteId: 9001 },
    });
  });

  it("marks the MR when the failed wake carried no comment", async () => {
    const castMarker = markerRecorder();
    await notifyDispatchFailure(
      silenceOptions({ notifyFailure: async () => undefined, castMarker }),
      "Rig 502",
      undefined,
      { undelivered: true },
    );
    expect(castMarker.mock.calls[0]?.[0]).toMatchObject({
      target: { kind: "merge_request" },
    });
  });

  it("gives each distinct wake its own failure note", async () => {
    // The reviewer's reproduction: two human notes on one MR, same role, same
    // mode, same reason, both silent. The first must not suppress the second —
    // `reason` is a fixed set, so a key without a per-wake discriminator would
    // hide every later silent wake behind the first note.
    const notifyFailure = vi.fn(async () => undefined);
    const castMarker = markerRecorder();
    const report = (noteId: number) =>
      notifyDispatchFailure(
        silenceOptions({
          work: { ...wake, noteId },
          notifyFailure,
          castMarker,
        }),
        "Rig 502",
        undefined,
        { undelivered: true },
      );
    await report(9001);
    await report(9002);
    expect(notifyFailure).toHaveBeenCalledTimes(2);
    // Each wake's ❌ lands once, on its own comment.
    expect(castMarker.mock.calls.map((call) => call[0].target)).toEqual([
      { kind: "comment", noteId: 9001 },
      { kind: "comment", noteId: 9002 },
    ]);
  });

  it("distinguishes two timestamped wakes with no note id", async () => {
    const notifyFailure = vi.fn(async () => undefined);
    const options = silenceOptions({
      work: { ...wake, noteId: undefined },
      notifyFailure,
    });
    await notifyDispatchFailure(
      options,
      "Rig 502",
      "1970-01-01T00:16:40.000Z",
      { undelivered: true },
    );
    await notifyDispatchFailure(
      options,
      "Rig 502",
      "1970-01-01T00:16:41.000Z",
      { undelivered: true },
    );
    expect(notifyFailure).toHaveBeenCalledTimes(2);
  });

  it("still posts at most one note for a single wake", async () => {
    // Two paths reach one wake: its dispatch threw, and the silence check for
    // the same wake runs anyway. Both share the wake's key, so the second is
    // silent — the at-most-once gate has one implementation.
    const notifyFailure = vi.fn(async () => undefined);
    const castMarker = markerRecorder();
    const { tasks, schedule } = collected();
    await notifyDispatchFailure(
      silenceOptions({
        work: { ...wake, noteId: 11 },
        notifyFailure,
        castMarker,
      }),
      "Rig 502",
      "1970-01-01T00:16:40.000Z",
      { undelivered: true },
    );
    scheduleSilenceCheck(
      silenceOptions({
        work: { ...wake, noteId: 11 },
        notifyFailure,
        castMarker,
        transcripts: { streamEntriesSince: async () => 0 },
        windowMs: 0,
        sleep: async () => {},
        schedule,
      }),
      "1970-01-01T00:16:40.000Z",
      async () => ({ outcome: "triggered the session again" }),
    );
    await Promise.all(tasks);
    expect(notifyFailure).toHaveBeenCalledTimes(1);
    // One wake, one ❌: the silence check shares the note's gate.
    expect(castMarker).toHaveBeenCalledTimes(1);
  });

  it("keeps the note when the marker fails", async () => {
    // The two reports are independent: an award that throws must not suppress
    // the failure note.
    const notifyFailure = vi.fn(async () => undefined);
    await notifyDispatchFailure(
      silenceOptions({
        work: { ...wake, noteId: 12 },
        notifyFailure,
        castMarker: async () => {
          throw new Error("award api down");
        },
      }),
      "Rig 502",
      undefined,
      { undelivered: true },
    );
    expect(notifyFailure).toHaveBeenCalledTimes(1);
  });

  it("casts ❌ even when no failure note sink is configured", async () => {
    // The marker shares the note's once-per-wake gate, not the note sink's
    // availability: a relay without one still reports the wake it missed.
    const castMarker = markerRecorder();
    await notifyDispatchFailure(
      silenceOptions({ work: { ...wake, noteId: 13 }, castMarker }),
      "Rig 502",
      undefined,
      { undelivered: true },
    );
    expect(castMarker).toHaveBeenCalledTimes(1);
    expect(castMarker.mock.calls[0]?.[0].target).toEqual({
      kind: "comment",
      noteId: 13,
    });
  });

  it("swallows a failing note, which must not replace the real error", async () => {
    const notifyFailure = vi.fn(async () => {
      throw new Error("note api down");
    });
    await expect(
      notifyDispatchFailure(
        silenceOptions({ notifyFailure }),
        "Rig 502",
        undefined,
        { undelivered: true },
      ),
    ).resolves.toBeUndefined();
    expect(notifyFailure).toHaveBeenCalledTimes(1);
  });

  it("notes the MR for a refused split, and casts no marker", async () => {
    // !228 merged into a runtime that was refusing wakes: no plan was ever
    // split and no note said so, which is why the loss had to be inferred from
    // an empty plan tree weeks later. The wake still owes the merged MR no
    // reply — delivery is the fact that earns the note here.
    const notifyFailure = vi.fn(async () => undefined);
    const castMarker = markerRecorder();
    await notifyDispatchFailure(
      silenceOptions({
        work: { ...wake, role: "scaffolder", mode: "split" },
        notifyFailure,
        castMarker,
      }),
      "Rig 502",
      undefined,
      { undelivered: true },
    );
    expect(notifyFailure).toHaveBeenCalledTimes(1);
    expect(notifyFailure).toHaveBeenCalledWith({
      projectId: "42",
      mrIid: 3,
      role: "scaffolder",
      message: "Dispatch to scaffolder failed: Rig 502",
    });
    // The plan still refuses the ❌: it answers a comment a reader is watching,
    // and a split has none.
    expect(castMarker).toHaveBeenCalledTimes(1);
    expect(castMarker.mock.calls[0]?.[0]?.skip).toBe("wake-expects-no-reply");
  });

  it("notes the MR for a refused epic-split, once per wake", async () => {
    // The once-per-wake key is what keeps a second failure path quiet, and it
    // is the note id or the dispatch stamp that separates two wakes. Same
    // wake, sent twice: one sentence.
    const notifyFailure = vi.fn(async () => undefined);
    const epicSplit: AgentWork = {
      ...wake,
      role: "scaffolder",
      mode: "epic-split",
      noteId: 9001,
    };
    for (const _ of [1, 2]) {
      await notifyDispatchFailure(
        silenceOptions({
          work: epicSplit,
          notifyFailure,
          castMarker: markerRecorder(),
        }),
        "Rig 503",
        undefined,
        { undelivered: true },
      );
    }
    expect(notifyFailure).toHaveBeenCalledTimes(1);
    expect(notifyFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "Dispatch to scaffolder failed: Rig 503",
      }),
    );
  });

  it("notes and marks a refused documenter wake, which now works on this MR", async () => {
    // The documenter is no longer a post-merge branch run: it documents the MR
    // in front of it, so a refused dispatch owes that MR a note and a ❌.
    const notifyFailure = vi.fn(async () => undefined);
    const castMarker = markerRecorder();
    await notifyDispatchFailure(
      silenceOptions({
        work: { ...wake, role: "documenter" },
        notifyFailure,
        castMarker,
      }),
      "Rig 502",
      undefined,
      { undelivered: true },
    );
    expect(notifyFailure).toHaveBeenCalledTimes(1);
    expect(castMarker).toHaveBeenCalled();
  });
});

describe("the silent-wake check", () => {
  // Every case that expects a note starts from a clear registry.
  beforeEach(() => resetFailureNotes());

  it("notes the MR once when the wake is silent on both attempts", async () => {
    // SPEC Item 1, option (a): the dispatch succeeds, so the throw path never
    // runs — the note comes from the durable stream read finding no entry and
    // the session read finding nothing alive, on the retry's second look too.
    const notifyFailure = vi.fn(async () => undefined);
    const castMarker = markerRecorder();
    const streamEntriesSince = vi.fn(async () => 0);
    const retry = vi.fn(async () => ({ outcome: "triggered the session again" }));
    const { tasks, schedule } = collected();
    scheduleSilenceCheck(
      silenceOptions({
        notifyFailure,
        castMarker,
        transcripts: { streamEntriesSince },
        windowMs: 0,
        sleep: async () => {},
        schedule,
      }),
      "1970-01-01T00:16:40.000Z",
      retry,
    );
    await Promise.all(tasks);
    expect(streamEntriesSince).toHaveBeenCalledWith(
      "agents/developer/kit-mr-1001-developer",
      expect.any(String),
    );
    // The wake was sent a second time, once, before the MR was told anything.
    expect(retry).toHaveBeenCalledTimes(1);
    expect(notifyFailure).toHaveBeenCalledTimes(1);
    expect(notifyFailure).toHaveBeenCalledWith({
      projectId: "42",
      mrIid: 3,
      role: "developer",
      message:
        "Dispatch to developer failed: no visible reply within 0s " +
        "(conversation kit-mr-1001-developer); retried once " +
        "(triggered the session again) and stayed silent",
    });
    // Delivered, so no ❌: this wake keeps the note and any 👀 the run cast.
    expect(castMarker).not.toHaveBeenCalled();
  });

  it("measures the retry's window from the retry, not the first dispatch", async () => {
    // Measured from the first stamp the second window is already past, so the
    // verdict is instant; a retry that writes nothing would then read as silent
    // even though it had its own window. The note stays keyed on the original
    // stamp, so one wake still yields one note.
    const notifyFailure = vi.fn(async () => undefined);
    const sinceIsos: string[] = [];
    let clock = 1_000_000;
    const { tasks, schedule } = collected();
    scheduleSilenceCheck(
      silenceOptions({
        notifyFailure,
        transcripts: {
          streamEntriesSince: async (_path: string, sinceIso: string) => {
            sinceIsos.push(sinceIso);
            return 0;
          },
        },
        windowMs: 3_000,
        now: () => clock,
        sleep: async () => {
          clock += 1_000;
        },
        schedule,
      }),
      "1970-01-01T00:16:40.000Z",
      async () => ({ outcome: "triggered the session again" }),
    );
    await Promise.all(tasks);
    expect(sinceIsos[0]).toBe("1970-01-01T00:16:40.000Z");
    // 1,003,000 ms: the retry's own window, not the first dispatch's.
    expect(sinceIsos.at(-1)).toBe("1970-01-01T00:16:43.000Z");
    expect(notifyFailure).toHaveBeenCalledTimes(1);
  });

  it("starts a replacement's window at the replacement's timestamp", async () => {
    const notifyFailure = vi.fn(async () => undefined);
    const sinceIsos: string[] = [];
    const { tasks, schedule } = collected();
    scheduleSilenceCheck(
      silenceOptions({
        notifyFailure,
        transcripts: {
          streamEntriesSince: async (_path: string, sinceIso: string) => {
            sinceIsos.push(sinceIso);
            return 0;
          },
        },
        windowMs: 0,
        now: () => 1_000_000,
        sleep: async () => {},
        schedule,
      }),
      "1970-01-01T00:16:40.000Z",
      async () => ({
        outcome: "replaced the session",
        replacedAt: "1970-01-01T00:16:45.000Z",
      }),
    );
    await Promise.all(tasks);
    expect(sinceIsos.at(-1)).toBe("1970-01-01T00:16:45.000Z");
    expect(notifyFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining(
          "retried once (replaced the session) and stayed silent",
        ),
      }),
    );
  });

  it("ends a provider-refused retry with the answer and no second window", async () => {
    const notifyFailure = vi.fn(
      async (_opts: { message: string }) => undefined,
    );
    const streamEntriesSince = vi.fn(async () => 0);
    const { tasks, schedule } = collected();
    scheduleSilenceCheck(
      silenceOptions({
        notifyFailure,
        transcripts: { streamEntriesSince },
        windowMs: 0,
        now: () => 1_000_000,
        sleep: async () => {},
        schedule,
      }),
      "1970-01-01T00:16:40.000Z",
      async () => ({
        outcome: "provider refused: insufficient balance",
        refused: true,
      }),
    );
    await Promise.all(tasks);
    // One check of the first window, none after the refusal.
    expect(streamEntriesSince).toHaveBeenCalledTimes(1);
    expect(notifyFailure).toHaveBeenCalledTimes(1);
    const message = String(notifyFailure.mock.calls[0]?.[0]?.message ?? "");
    expect(message).toContain("provider refused: insufficient balance");
    expect(message).not.toContain("stayed silent");
  });

  it("does not note the MR when the wake produced a visible reply", async () => {
    const notifyFailure = vi.fn(async () => undefined);
    const castMarker = markerRecorder();
    const retry = vi.fn(async () => ({ outcome: "triggered the session again" }));
    const { tasks, schedule } = collected();
    scheduleSilenceCheck(
      silenceOptions({
        notifyFailure,
        castMarker,
        transcripts: { streamEntriesSince: async () => 4 },
        windowMs: 60_000,
        sleep: async () => {},
        schedule,
      }),
      "1970-01-01T00:16:40.000Z",
      retry,
    );
    await Promise.all(tasks);
    expect(retry).not.toHaveBeenCalled();
    expect(notifyFailure).not.toHaveBeenCalled();
    expect(castMarker).not.toHaveBeenCalled();
  });

  it("does not note the MR when the stream read itself fails", async () => {
    // A detector outage is not silence: null must never become a note.
    const notifyFailure = vi.fn(async () => undefined);
    const retry = vi.fn(async () => ({ outcome: "triggered the session again" }));
    const { tasks, schedule } = collected();
    scheduleSilenceCheck(
      silenceOptions({
        notifyFailure,
        transcripts: { streamEntriesSince: async () => null },
        windowMs: 60_000,
        sleep: async () => {},
        schedule,
      }),
      "1970-01-01T00:16:40.000Z",
      retry,
    );
    await Promise.all(tasks);
    expect(retry).not.toHaveBeenCalled();
    expect(notifyFailure).not.toHaveBeenCalled();
  });

  it("does not note a wake whose session is still working at the deadline", async () => {
    // Empty stream, live session: a long tool call writes nothing until it
    // returns, so this is "no output yet", not "nothing is running".
    for (const status of ["running", "creating"]) {
      const notifyFailure = vi.fn(async () => undefined);
      const castMarker = markerRecorder();
      const retry = vi.fn(async () => ({ outcome: "triggered the session again" }));
      const { tasks, schedule } = collected();
      scheduleSilenceCheck(
        silenceOptions({
          notifyFailure,
          castMarker,
          readSession: async () => ({ status }),
          transcripts: { streamEntriesSince: async () => 0 },
          windowMs: 0,
          now: () => 1_000_000,
          sleep: async () => {},
          schedule,
        }),
        "1970-01-01T00:16:40.000Z",
        retry,
      );
      await Promise.all(tasks);
      expect(notifyFailure).not.toHaveBeenCalled();
      // A live session is not a failed wake: no ❌ against a visible 👀.
      expect(castMarker).not.toHaveBeenCalled();
      expect(retry).not.toHaveBeenCalled();
    }
  });

  it("does not note the MR when the retry is answered", async () => {
    const notifyFailure = vi.fn(async () => undefined);
    let reads = 0;
    const { tasks, schedule } = collected();
    scheduleSilenceCheck(
      silenceOptions({
        notifyFailure,
        transcripts: {
          streamEntriesSince: async () => {
            reads += 1;
            // First attempt: silent. Retry: a tool outcome lands.
            return reads === 1 ? 0 : 1;
          },
        },
        windowMs: 0,
        sleep: async () => {},
        schedule,
      }),
      "1970-01-01T00:16:40.000Z",
      async () => ({ outcome: "triggered the session again" }),
    );
    await Promise.all(tasks);
    expect(reads).toBe(2);
    expect(notifyFailure).not.toHaveBeenCalled();
  });

  it("does not note the MR when the session read itself fails", async () => {
    // A status read that throws is a runtime blip, not proof the session died:
    // read as dead it would re-dispatch a working session and then report it.
    const notifyFailure = vi.fn(async () => undefined);
    const retry = vi.fn(async () => ({ outcome: "triggered the session again" }));
    const { tasks, schedule } = collected();
    scheduleSilenceCheck(
      silenceOptions({
        notifyFailure,
        readSession: async () => {
          throw new Error("runtime 502");
        },
        transcripts: { streamEntriesSince: async () => 0 },
        windowMs: 0,
        sleep: async () => {},
        schedule,
      }),
      "1970-01-01T00:16:40.000Z",
      retry,
    );
    await Promise.all(tasks);
    expect(retry).not.toHaveBeenCalled();
    expect(notifyFailure).not.toHaveBeenCalled();
  });

  it("notes the wake once when the retry cannot be sent", async () => {
    // One retry, never a loop: a redispatch that throws still leaves the MR
    // told, once, and names what the retry came back with.
    const notifyFailure = vi.fn(async () => undefined);
    const retry = vi.fn(async () => {
      throw new Error("runtime 502");
    });
    const { tasks, schedule } = collected();
    scheduleSilenceCheck(
      silenceOptions({
        notifyFailure,
        readSession: async () => ({ status: "idle" }),
        transcripts: { streamEntriesSince: async () => 0 },
        windowMs: 0,
        sleep: async () => {},
        schedule,
      }),
      "1970-01-01T00:16:40.000Z",
      retry,
    );
    await Promise.all(tasks);
    expect(retry).toHaveBeenCalledTimes(1);
    expect(notifyFailure).toHaveBeenCalledTimes(1);
    expect(notifyFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining(
          "retried once and could not be re-sent: runtime 502",
        ),
      }),
    );
  });

  it("opens no second window and posts no note when the re-send stopped", async () => {
    const notifyFailure = vi.fn(async () => undefined);
    const streamEntriesSince = vi.fn(async () => 0);
    const { tasks, schedule } = collected();
    scheduleSilenceCheck(
      silenceOptions({
        notifyFailure,
        transcripts: { streamEntriesSince },
        windowMs: 0,
        sleep: async () => {},
        schedule,
      }),
      "1970-01-01T00:16:40.000Z",
      async () => ({ outcome: "not sent again: the MR is merged", stopped: true }),
    );
    await Promise.all(tasks);
    expect(streamEntriesSince).toHaveBeenCalledTimes(1);
    expect(notifyFailure).not.toHaveBeenCalled();
  });

  it("waits out the window before calling a wake silent", async () => {
    const notifyFailure = vi.fn(async () => undefined);
    let clock = 1_000_000;
    const calls: number[] = [];
    const { tasks, schedule } = collected();
    scheduleSilenceCheck(
      silenceOptions({
        notifyFailure,
        transcripts: {
          streamEntriesSince: async () => {
            calls.push(clock);
            return 0;
          },
        },
        windowMs: 3_000,
        now: () => clock,
        // Each poll advances the clock; the third crosses the deadline.
        sleep: async () => {
          clock += 1_000;
        },
        schedule,
      }),
      "1970-01-01T00:16:40.000Z",
      async () => ({ outcome: "triggered the session again" }),
    );
    await Promise.all(tasks);
    expect(calls.length).toBeGreaterThan(1);
    expect(notifyFailure).toHaveBeenCalledTimes(1);
  });

  it("does not start the silence check without a reader", () => {
    const schedule = vi.fn();
    scheduleSilenceCheck(
      silenceOptions({
        notifyFailure: async () => undefined,
        windowMs: 0,
        schedule,
      }),
      "1970-01-01T00:16:40.000Z",
      async () => ({ outcome: "triggered the session again" }),
    );
    expect(schedule).not.toHaveBeenCalled();
  });

  it("writes nothing for a split that was delivered and then stayed silent", async () => {
    // The silent-wake path keeps its split exemption: a delivered split that
    // never speaks is not a night's note.
    const notifyFailure = vi.fn(async () => undefined);
    const { tasks, schedule } = collected();
    scheduleSilenceCheck(
      silenceOptions({
        work: { ...wake, role: "scaffolder", mode: "split" },
        notifyFailure,
        transcripts: { streamEntriesSince: async () => 0 },
        windowMs: 0,
        sleep: async () => {},
        schedule,
      }),
      "1970-01-01T00:16:40.000Z",
      async () => ({ outcome: "triggered the session again" }),
    );
    await Promise.all(tasks);
    expect(notifyFailure).not.toHaveBeenCalled();
  });

  it("does not check a wake that owes the MR nothing", async () => {
    const notifyFailure = vi.fn(async () => undefined);
    const streamEntriesSince = vi.fn(async () => 0);
    const { tasks, schedule } = collected();
    scheduleSilenceCheck(
      silenceOptions({
        work: { ...wake, role: "scaffolder", mode: "split" },
        notifyFailure,
        transcripts: { streamEntriesSince },
        windowMs: 0,
        sleep: async () => {},
        schedule,
      }),
      "1970-01-01T00:16:40.000Z",
      async () => ({ outcome: "triggered the session again" }),
    );
    await Promise.all(tasks);
    expect(streamEntriesSince).not.toHaveBeenCalled();
    expect(notifyFailure).not.toHaveBeenCalled();
  });
});
