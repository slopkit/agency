import { describe, expect, it } from "vitest";
import { parseKitMentions } from "./mentions.ts";

describe("parseKitMentions", () => {
  it("finds plain @kit-* usernames", () => {
    expect(parseKitMentions("hey @kit-developer please look")).toEqual([
      "developer",
    ]);
  });

  it("finds multiple mentions in order, unique", () => {
    expect(
      parseKitMentions("@kit-planner and @kit-developer and @kit-planner again"),
    ).toEqual(["planner", "developer"]);
  });

  it("parses GitLab markdown mention links", () => {
    expect(
      parseKitMentions(
        "ping [@kit-reviewer](https://gitlab.techtailors.net/kit-reviewer)",
      ),
    ).toEqual(["reviewer"]);
  });

  it("parses markdown links that only embed the username in the URL", () => {
    expect(
      parseKitMentions(
        "see [Gilfoyle](https://gitlab.techtailors.net/kit-reviewer)",
      ),
    ).toEqual(["reviewer"]);
  });

  it("ignores unknown kit-* and non-kit mentions", () => {
    expect(parseKitMentions("@kit-debugger @alice @kit-nope")).toEqual([]);
  });

  it("finds @kit-documenter", () => {
    expect(parseKitMentions("please revert @kit-documenter")).toEqual([
      "documenter",
    ]);
  });

  it("recognizes @kit-steward", () => {
    expect(parseKitMentions("hey @kit-steward please look")).toEqual(["steward"]);
  });

  it("returns empty for empty or mention-free body", () => {
    expect(parseKitMentions("")).toEqual([]);
    expect(parseKitMentions("no agents here")).toEqual([]);
  });
});
