import { describe, expect, it } from "vitest";
import {
  WAKE_EXPECTS_REPLY_KEY,
  WAKE_ORIGIN_KEY,
  formatTurnLine,
  turnLane,
} from "./turn-lane.ts";

describe("turnLane", () => {
  it("renders a human note as chat", () => {
    expect(turnLane({ [WAKE_ORIGIN_KEY]: "agent" })).toBe("chat");
  });

  it("renders machine wakes as activity", () => {
    for (const origin of ["split", "epic-split", "document"]) {
      expect(turnLane({ [WAKE_ORIGIN_KEY]: origin })).toBe("activity");
    }
  });

  it("defaults to chat for a turn with no marker", () => {
    // A turn written before the marker existed is a person's, as far as a
    // presenter can prove.
    expect(turnLane({})).toBe("chat");
    expect(turnLane({ [WAKE_ORIGIN_KEY]: 7 })).toBe("chat");
  });
});

describe("formatTurnLine", () => {
  it("shows a human turn as the prompt text alone", () => {
    expect(
      formatTurnLine(
        {
          [WAKE_ORIGIN_KEY]: "agent",
          [WAKE_EXPECTS_REPLY_KEY]: true,
        },
        "please deepen auth",
      ),
    ).toBe("please deepen auth");
  });

  it("labels a machine wake with its origin", () => {
    expect(
      formatTurnLine(
        {
          [WAKE_ORIGIN_KEY]: "split",
          [WAKE_EXPECTS_REPLY_KEY]: false,
        },
        "Split this spec into epics",
      ),
    ).toBe("[split] Split this spec into epics");
    expect(
      formatTurnLine(
        { [WAKE_ORIGIN_KEY]: "document" },
        "Write the docs",
      ),
    ).toBe("[document] Write the docs");
  });
});
