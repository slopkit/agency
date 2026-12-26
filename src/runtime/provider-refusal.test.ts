import { describe, expect, it } from "vitest";
import { classifyProviderRefusal } from "./provider-refusal.ts";

describe("classifyProviderRefusal", () => {
  it.each([
    ["Provider is not configured: deepseek", "replaceable"],
    ["FlueError: dispatch(...) failed: Provider is not configured: deepseek", "replaceable"],
    ["session agency-42-3-developer has no filesystem", "replaceable"],
    ["insufficient_balance_error", "billing"],
    ["402 Insufficient Balance", "billing"],
    ['{"error":{"type":"insufficient_balance_error","message":"Insufficient Balance"}}', "billing"],
    ["prompt failed: 409", "ordinary"],
    ["runtime 502", "ordinary"],
    ["session failed: prompt turn ended with an error", "ordinary"],
    ["", "ordinary"],
  ])("%s → %s", (message, expected) => {
    expect(classifyProviderRefusal(new Error(message))).toBe(expected);
  });

  it("reads a thrown string as its own message", () => {
    expect(classifyProviderRefusal("Provider is not configured: deepseek")).toBe(
      "replaceable",
    );
    expect(classifyProviderRefusal(null)).toBe("ordinary");
  });
});
