import { describe, expect, it } from "vitest";
import {
  WAKE_EXPECTS_REPLY_KEY,
  WAKE_ORIGIN_KEY,
  dispatchFailureNote,
  isConversationRole,
  isDispatchFailureNote,
  notesRefusedDispatch,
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

describe("dispatchFailureNote / isDispatchFailureNote", () => {
  it("writes one sentence and reads it back", () => {
    const body = dispatchFailureNote(
      "developer",
      "trigger failed name=agency-102-229-developer status=503",
    );
    expect(body).toBe(
      "Dispatch to developer failed: trigger failed name=agency-102-229-developer status=503",
    );
    expect(isDispatchFailureNote(body)).toBe(true);
    expect(isDispatchFailureNote(body, "developer")).toBe(true);
  });

  it("recognises the head whatever the detail became", () => {
    // Redaction, truncation and a runtime's own wording all live after the
    // colon; the head and the role are the fixed part.
    expect(
      isDispatchFailureNote("Dispatch to tester failed: [redacted]"),
    ).toBe(true);
    expect(
      isDispatchFailureNote("Dispatch to reviewer failed: "),
    ).toBe(true);
  });

  it("does not read a report note as the failure sentence", () => {
    expect(
      isDispatchFailureNote("Looks good. Found one thing: `Dispatch to …`"),
    ).toBe(false);
    expect(isDispatchFailureNote("")).toBe(false);
    expect(isDispatchFailureNote(null)).toBe(false);
  });

  it("can narrow to one role's wake", () => {
    // The note on !229 was authored as the developer while the label named the
    // reviewer; a caller that asks about one role must not match the other.
    const body = dispatchFailureNote("developer", "status=503");
    expect(isDispatchFailureNote(body, "developer")).toBe(true);
    expect(isDispatchFailureNote(body, "reviewer")).toBe(false);
  });
});

describe("notesRefusedDispatch", () => {
  it("keeps every reply-expecting wake", () => {
    expect(notesRefusedDispatch({ role: "developer", mode: "agent", mrIid: 3 }))
      .toBe(true);
    expect(notesRefusedDispatch({ role: "reviewer", mrIid: 3 })).toBe(true);
  });

  it("adds the merge-time fan-out, which owes the merged MR no reply", () => {
    expect(notesRefusedDispatch({ role: "scaffolder", mode: "split", mrIid: 228 }))
      .toBe(true);
    expect(
      notesRefusedDispatch({ role: "scaffolder", mode: "epic-split", mrIid: 4 }),
    ).toBe(true);
  });

  it("still refuses a fan-out wake with no MR to write to", () => {
    expect(notesRefusedDispatch({ role: "scaffolder", mode: "split", mrIid: 0 }))
      .toBe(false);
    expect(notesRefusedDispatch({ role: "scaffolder", mode: "split" })).toBe(
      false,
    );
  });

  it("leaves wipe, document and the mentions silent", () => {
    expect(notesRefusedDispatch({ role: "wipe", mode: "wipe", mrIid: 3 })).toBe(
      false,
    );
    expect(
      notesRefusedDispatch({ role: "documenter", mode: "document", mrIid: 3 }),
    ).toBe(false);
    expect(notesRefusedDispatch({ role: "steward", mode: "agent", mrIid: 3 }))
      .toBe(false);
  });
});
