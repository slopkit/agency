import { describe, expect, it } from "vitest";
import { createRelayObservability, type RelayEvent } from "./observability.ts";

describe("relay observability", () => {
  it("keeps events and derives session links", () => {
    const obs = createRelayObservability({ maxEvents: 10 });
    obs.recordEvent({
      kind: "dispatch",
      projectId: "42",
      mrIid: 3,
      role: "scaffolder",
      action: "create",
      sessionName: "agency-42-3-scaffolder",
      sessionId: "sess-1",
      ok: true,
    });
    obs.recordEvent({
      kind: "dispatch",
      projectId: "42",
      mrIid: 3,
      role: "scaffolder",
      action: "prompt",
      sessionName: "agency-42-3-scaffolder",
      sessionId: "sess-1",
      ok: true,
    });
    expect(obs.events()).toHaveLength(2);
    expect(obs.sessions()).toEqual([
      expect.objectContaining({
        name: "agency-42-3-scaffolder",
        id: "sess-1",
        role: "scaffolder",
      }),
    ]);
  });

  it("hands the same event to persist and still returns it", async () => {
    const seen: RelayEvent[] = [];
    const obs = createRelayObservability({
      persist: async (event) => {
        seen.push(event);
      },
    });
    const item = obs.recordEvent({
      kind: "dispatch",
      projectId: "42",
      action: "create",
      at: "2026-10-31T03:00:00.000Z",
    });
    await obs.flushed();
    expect(seen).toEqual([item]);
    expect(seen[0]).toMatchObject({ kind: "dispatch", projectId: "42" });
  });

  it("survives a persist that rejects and keeps writing the next event", async () => {
    const seen: string[] = [];
    const obs = createRelayObservability({
      persist: async (event) => {
        seen.push(event.kind);
        if (event.kind === "first") throw new Error("db down");
      },
    });
    // The ring is the product; a failed copy is not the caller's problem.
    expect(obs.recordEvent({ kind: "first" })).toMatchObject({ kind: "first" });
    obs.recordEvent({ kind: "second" });
    await obs.flushed();
    expect(obs.events().map((e) => e.kind)).toEqual(["second", "first"]);
    // One failure does not open a gap: the next append still runs.
    expect(seen).toEqual(["first", "second"]);
  });

  it("writes events in recording order", async () => {
    const order: string[] = [];
    let release: (() => void) | undefined;
    const obs = createRelayObservability({
      persist: async (event) => {
        if (event.kind === "slow") {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        }
        order.push(event.kind);
      },
    });
    obs.recordEvent({ kind: "slow" });
    obs.recordEvent({ kind: "next" });
    // Give the queue a turn: a broken chain (one append per event, each
    // independent) would let "next" land while "slow" is still held.
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(order).toEqual([]);
    release?.();
    await obs.flushed();
    expect(order).toEqual(["slow", "next"]);
  });

  it("does not persist log lines", async () => {
    const seen: RelayEvent[] = [];
    const obs = createRelayObservability({
      persist: async (event) => {
        seen.push(event);
      },
    });
    obs.recordLog("info", "relay: something");
    await obs.flushed();
    expect(seen).toEqual([]);
  });

  it("reads the log once it has caught up with the ring", async () => {
    const stored: RelayEvent[] = [];
    const obs = createRelayObservability({
      persisted: {
        append: async () => undefined,
        recent: async (limit: number) => stored.slice(-limit).reverse(),
      },
      persist: async (event) => {
        stored.push(event);
      },
    });
    obs.recordEvent({ kind: "dispatch", at: "2026-10-31T03:00:00.000Z" });
    await obs.flushed();
    const read = await obs.readEvents(10);
    // Caught up and non-empty: the durable record answers, in its order.
    expect(read).toMatchObject({ eventSource: "postgres", caughtUp: true });
    expect(read.events.map((e) => e.kind)).toEqual(["dispatch"]);
  });

  it("reads the ring while an append is still in flight", async () => {
    let release: (() => void) | undefined;
    const obs = createRelayObservability({
      persisted: { append: async () => undefined, recent: async () => [] },
      persist: async () => {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
      },
    });
    obs.recordEvent({ kind: "dispatch", action: "create" });
    const read = await obs.readEvents(10);
    // The table has not taken this event yet; the ring has. A read that
    // preferred the table here would hide the event a post-mortem wants.
    expect(read).toMatchObject({ eventSource: "memory", caughtUp: false });
    expect(read.events.map((e) => e.kind)).toEqual(["dispatch"]);
    release?.();
  });

  it("falls back to the ring when the log read rejects", async () => {
    const obs = createRelayObservability({
      persisted: {
        append: async () => undefined,
        recent: async () => {
          throw new Error("db down");
        },
      },
      persist: async () => undefined,
    });
    obs.recordEvent({ kind: "dispatch" });
    await obs.flushed();
    const read = await obs.readEvents(10);
    expect(read).toMatchObject({ eventSource: "memory", caughtUp: false });
    expect(read.events).toHaveLength(1);
  });

  it("trims log ring by bytes", () => {
    const obs = createRelayObservability({ maxLogBytes: 30 });
    obs.recordLog("info", "aaaaaaaaaa");
    obs.recordLog("info", "bbbbbbbbbb");
    obs.recordLog("info", "cccccccccc");
    obs.recordLog("info", "dddddddddd");
    const texts = obs.logs().map((l) => l.text);
    expect(texts[0]).not.toBe("aaaaaaaaaa");
    expect(texts.at(-1)).toBe("dddddddddd");
  });
});
