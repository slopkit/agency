import { describe, expect, it } from "vitest";
import {
  assertConversationId,
  flueConversationId,
  guardianConversationId,
  operatorConversationId,
  stewardConversationId,
} from "./conversation-id.ts";

describe("flueConversationId", () => {
  it("scopes by GitLab MR id (global) and role", () => {
    expect(flueConversationId({ mrId: 8444, role: "scaffolder" })).toBe(
      "kit-mr-8444-scaffolder",
    );
    expect(flueConversationId({ mrId: 8444, role: "planner" })).toBe(
      "kit-mr-8444-planner",
    );
  });

  it("keeps the same id across CI runs (no job suffix)", () => {
    const a = flueConversationId({ mrId: 99, role: "developer" });
    const b = flueConversationId({ mrId: 99, role: "developer" });
    expect(a).toBe(b);
    expect(a).not.toMatch(/job/);
  });

  it("uses a distinct split suffix under the same MR+role", () => {
    expect(
      flueConversationId({ mrId: 8444, role: "scaffolder", mode: "split" }),
    ).toBe("kit-mr-8444-scaffolder-split");
  });

  it("uses a distinct epic-split suffix under the same MR+role", () => {
    expect(
      flueConversationId({
        mrId: 8444,
        role: "scaffolder",
        mode: "epic-split",
      }),
    ).toBe("kit-mr-8444-scaffolder-epic-split");
  });

  it("uses a distinct document suffix under the same MR+role", () => {
    expect(
      flueConversationId({
        mrId: 8444,
        role: "documenter",
        mode: "document",
      }),
    ).toBe("kit-mr-8444-documenter-document");
  });

  it("rejects non-positive MR ids", () => {
    expect(() => flueConversationId({ mrId: 0, role: "scaffolder" })).toThrow(
      /mrId/,
    );
  });

  it("scopes a direct-push document run by commit SHA", () => {
    expect(
      flueConversationId({
        mrId: 0,
        role: "documenter",
        mode: "document",
        commitSha: "deadbeef0123456789abcd",
      }),
    ).toBe("kit-push-deadbeef0123-documenter-document");
  });
});

describe("stewardConversationId", () => {
  it("builds a steward cron conversation id", () => {
    expect(stewardConversationId("2026-10-03")).toBe(
      "kit-cron-steward-2026-10-03",
    );
  });

  it("rejects a non-YYYY-MM-DD date", () => {
    expect(() => stewardConversationId("nope")).toThrow();
  });
});

describe("guardianConversationId", () => {
  it("builds a guardian cron conversation id", () => {
    expect(guardianConversationId("42", "2026-10-04")).toBe(
      "kit-cron-guardian-42-2026-10-04",
    );
    expect(() => guardianConversationId("42", "nope")).toThrow();
  });
});

describe("operatorConversationId", () => {
  it("prefixes the human-chosen conversation id", () => {
    expect(operatorConversationId("x")).toBe("kit-operator-x");
    expect(operatorConversationId("design-review")).toBe(
      "kit-operator-design-review",
    );
  });

  it("round-trips a multi-word id", () => {
    expect(operatorConversationId("ship_clickup-2026.10")).toBe(
      "kit-operator-ship_clickup-2026.10",
    );
  });

  it("is stable across calls, so a second prompt reuses the session", () => {
    expect(operatorConversationId("topic")).toBe(
      operatorConversationId("topic"),
    );
  });

  it("accepts the relay's MR-derived key", () => {
    expect(operatorConversationId("7-99")).toBe("kit-operator-7-99");
  });

  it("rejects empty, whitespace, and unsafe ids", () => {
    for (const bad of ["", "   ", "a/b", "a b", "-a", "a:b", "é"]) {
      expect(() => operatorConversationId(bad)).toThrow(/operatorConversationId/);
    }
  });

  it("trims a padded id through the shared guard", () => {
    expect(assertConversationId("  x  ")).toBe("x");
  });
});
