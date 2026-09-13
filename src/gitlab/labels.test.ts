import { describe, expect, it } from "vitest";
import { KIT, parseMrStatus, STATUS } from "./labels.ts";

describe("KIT labels", () => {
  it("exposes docs and preview kinds", () => {
    expect(KIT.docs).toBe("kit::docs");
    expect(KIT.preview).toBe("kit::preview");
  });
});

describe("parseMrStatus", () => {
  it("returns the first status::* label", () => {
    expect(parseMrStatus([KIT.task, STATUS.ready, "other"])).toBe(
      STATUS.ready,
    );
    expect(parseMrStatus([KIT.spec])).toBeNull();
  });
});
