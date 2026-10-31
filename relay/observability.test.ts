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

  it("hands the same event to persist and still returns it", () => {
    const seen: RelayEvent[] = [];
    const obs = createRelayObservability({
      persist: (event) => {
        seen.push(event);
      },
    });
    const item = obs.recordEvent({
      kind: "dispatch",
      projectId: "42",
      action: "create",
      at: "2026-10-31T03:00:00.000Z",
    });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toBe(item);
    expect(seen[0]).toMatchObject({
      kind: "dispatch",
      projectId: "42",
      at: "2026-10-31T03:00:00.000Z",
    });
  });

  it("survives a persist that throws", () => {
    const obs = createRelayObservability({
      persist: () => {
        throw new Error("db down");
      },
    });
    // The ring is the product; a failed copy is not the caller's problem.
    expect(obs.recordEvent({ kind: "dispatch", action: "create" })).toMatchObject(
      { kind: "dispatch", action: "create" },
    );
    expect(obs.events()).toHaveLength(1);
  });

  it("does not persist log lines", () => {
    const seen: RelayEvent[] = [];
    const obs = createRelayObservability({ persist: (event) => seen.push(event) });
    obs.recordLog("info", "relay: something");
    expect(seen).toEqual([]);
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
