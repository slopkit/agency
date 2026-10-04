import { describe, expect, it } from "vitest";
import { ALL_AGENT_ROLES, KIT, parseMrStatus, STATUS } from "./labels.ts";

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

describe("guardian role model", () => {
  it("is an agent role", () => {
    expect(ALL_AGENT_ROLES).toContain("guardian");
  });
  it("defines the protector marker label", () => {
    expect(KIT.protector).toBe("kit::protector");
  });
});
