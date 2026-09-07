import { describe, expect, it } from "vitest";
import { createRelayObservability } from "./observability.ts";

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
