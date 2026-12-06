import { describe, expect, it } from "vitest";
import { parseAgentMentions } from "./mentions.ts";

describe("parseAgentMentions", () => {
  it("finds plain @bot-* usernames", () => {
    expect(parseAgentMentions("hey @bot-developer please look")).toEqual([
      "developer",
    ]);
  });

  it("finds multiple mentions in order, unique", () => {
    expect(
      parseAgentMentions("@bot-planner and @bot-developer and @bot-planner again"),
    ).toEqual(["planner", "developer"]);
  });

  it("parses GitLab markdown mention links", () => {
    expect(
      parseAgentMentions(
        "ping [@bot-reviewer](https://gitlab.techtailors.net/bot-reviewer)",
      ),
    ).toEqual(["reviewer"]);
  });

  it("parses markdown links that only embed the username in the URL", () => {
    expect(
      parseAgentMentions(
        "see [Gilfoyle](https://gitlab.techtailors.net/bot-reviewer)",
      ),
    ).toEqual(["reviewer"]);
  });

  it("ignores unknown bot-* and non-kit mentions", () => {
    expect(parseAgentMentions("@bot-debugger @alice @bot-nope")).toEqual([]);
  });

  it("finds @bot-documenter", () => {
    expect(parseAgentMentions("please revert @bot-documenter")).toEqual([
      "documenter",
    ]);
  });

  it("recognizes @bot-steward", () => {
    expect(parseAgentMentions("hey @bot-steward please look")).toEqual(["steward"]);
  });

  it("returns empty for empty or mention-free body", () => {
    expect(parseAgentMentions("")).toEqual([]);
    expect(parseAgentMentions("no agents here")).toEqual([]);
  });
});
