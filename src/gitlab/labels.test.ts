import { describe, expect, it } from "vitest";
import { KIT, parseMrStatus, STATUS } from "./labels.ts";

describe("parseMrStatus", () => {
  it("returns the first status::* label", () => {
    expect(parseMrStatus([KIT.task, STATUS.ready, "other"])).toBe(
      STATUS.ready,
    );
    expect(parseMrStatus([KIT.spec])).toBeNull();
  });
});
