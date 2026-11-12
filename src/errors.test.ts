import { describe, expect, it } from "vitest";
import { errorMessage } from "./errors.ts";

describe("errorMessage", () => {
  it("uses an Error's own message", () => {
    expect(errorMessage(new Error("boom"))).toBe("boom");
  });

  it("keeps the subclass name out of the text", () => {
    class Retryable extends Error {
      constructor() {
        super("edge answered 522");
        this.name = "Retryable";
      }
    }
    expect(errorMessage(new Retryable())).toBe("edge answered 522");
  });

  it("stringifies a thrown value that is not an Error", () => {
    expect(errorMessage("plain string")).toBe("plain string");
    expect(errorMessage(42)).toBe("42");
    expect(errorMessage({ code: 7 })).toBe("[object Object]");
  });

  it("answers an empty string for a nullish caught value", () => {
    // Deliberate: a log line must not read "undefined" or "null". A caller
    // that builds `String(error)` by hand does, which is why this rule has one
    // home. Nothing in the repo throws a nullish value (`only-throw-error` is
    // on), so the difference is not reachable from our own code.
    expect(errorMessage(null)).toBe("");
    expect(errorMessage(undefined)).toBe("");
  });
});
