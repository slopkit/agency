import { describe, expect, it } from "vitest";
import {
  WAKE_EXPECTS_REPLY_KEY,
  WAKE_ORIGIN_KEY,
  isConversationRole,
  shouldNotifyMissingReply,
  wakeExpectsReply,
  wakeMarker,
  wakeOrigin,
} from "./wake-delivery.ts";

describe("wakeOrigin", () => {
  it("mirrors the delivered mode", () => {
    expect(wakeOrigin({ mode: "agent" })).toBe("agent");
    expect(wakeOrigin({ mode: "split" })).toBe("split");
    expect(wakeOrigin({ mode: "epic-split" })).toBe("epic-split");
    expect(wakeOrigin({ mode: "document" })).toBe("document");
  });

  it("defaults to the agent mode when none is set", () => {
    expect(wakeOrigin({})).toBe("agent");
  });
});

describe("wakeExpectsReply", () => {
  it("is true only for wake modes that reply on this MR", () => {
    expect(wakeExpectsReply({ role: "developer", mode: "agent" })).toBe(true);
    expect(wakeExpectsReply({ role: "developer" })).toBe(true);
    expect(wakeExpectsReply({ role: "reviewer", mode: "agent" })).toBe(true);
  });

  it("is false for the fan-out modes, the wipe, and the mentions", () => {
    expect(wakeExpectsReply({ role: "scaffolder", mode: "split" })).toBe(false);
    expect(wakeExpectsReply({ role: "scaffolder", mode: "epic-split" })).toBe(false);
    expect(wakeExpectsReply({ role: "documenter", mode: "document" })).toBe(false);
    expect(wakeExpectsReply({ role: "wipe", mode: "wipe" })).toBe(false);
    expect(wakeExpectsReply({ role: "steward", mode: "agent" })).toBe(false);
    expect(wakeExpectsReply({ role: "operator", mode: "agent" })).toBe(false);
  });
});

describe("shouldNotifyMissingReply", () => {
  it("only fires for a reply-expecting agent-mode wake", () => {
    expect(shouldNotifyMissingReply({ role: "developer", mode: "agent" })).toBe(true);
    expect(shouldNotifyMissingReply({ role: "scaffolder", mode: "split" })).toBe(false);
    expect(shouldNotifyMissingReply({ role: "documenter", mode: "document" })).toBe(
      false,
    );
    expect(shouldNotifyMissingReply({ role: "steward", mode: "agent" })).toBe(false);
  });
});

describe("isConversationRole", () => {
  it("names the two conversation-scoped session roles", () => {
    expect(isConversationRole("steward")).toBe(true);
    expect(isConversationRole("operator")).toBe(true);
    expect(isConversationRole("developer")).toBe(false);
  });
});

describe("wakeMarker", () => {
  it("carries origin and expectation as separate fields", () => {
    expect(wakeMarker({ role: "developer", mode: "agent" })).toEqual({
      [WAKE_ORIGIN_KEY]: "agent",
      [WAKE_EXPECTS_REPLY_KEY]: true,
    });
    expect(wakeMarker({ role: "scaffolder", mode: "split" })).toEqual({
      [WAKE_ORIGIN_KEY]: "split",
      [WAKE_EXPECTS_REPLY_KEY]: false,
    });
  });
});
