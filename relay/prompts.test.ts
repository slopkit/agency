import { describe, expect, it } from "vitest";
import type { AgentWork } from "../src/relay/types.ts";
import {
  indexerMentionPrompt,
  mrHeadLines,
  mrPayload,
  noteContextLines,
  operatorMrContextLines,
  operatorMentionPrompt,
  stewardMentionPrompt,
} from "./prompts.ts";

const operatorWork: AgentWork = {
  projectId: "102",
  projectPath: "slopkit/agency",
  mrIid: 47,
  mrId: 4711,
  role: "operator",
  message: "@bot-operator have a look at this MR",
  reason: "human_note",
  mode: "agent",
  noteId: 61,
  noteBody: "@bot-operator have a look at this MR",
  author: "alice",
  mrTitle: "Add auth",
  mrUrl: "https://gitlab.example/slopkit/agency/-/merge_requests/47",
};

const stewardWork: AgentWork = {
  projectId: "99",
  projectPath: "slopkit/child",
  mrIid: 7,
  mrId: 900,
  role: "steward",
  message: "@bot-steward please sweep",
  reason: "human_note",
  mode: "agent",
  noteId: 12,
  noteBody: "@bot-steward please sweep",
  author: "alice",
  mrTitle: "Add auth",
  mrUrl: "https://gitlab.example/slopkit/child/-/merge_requests/7",
};

const indexerWork: AgentWork = {
  ...stewardWork,
  role: "indexer",
  message: "@bot-indexer the page is wrong",
  noteBody: "@bot-indexer the page is wrong",
};

describe("mrHeadLines", () => {
  it("writes the four MR lines in order", () => {
    expect(mrHeadLines(operatorWork)).toEqual([
      "Project: slopkit/agency",
      "MR title: Add auth",
      "MR URL: https://gitlab.example/slopkit/agency/-/merge_requests/47",
      "Author: alice",
    ]);
  });

  it("names what the wake does not carry instead of dropping the line", () => {
    expect(mrHeadLines({})).toEqual([
      "Project: (unknown)",
      "MR title: (unknown)",
      "MR URL: (unknown)",
      "Author: unknown",
    ]);
  });
});

describe("noteContextLines", () => {
  it("carries the note id and the note body", () => {
    expect(noteContextLines(operatorWork)).toEqual([
      "Note id: 61",
      "Note: @bot-operator have a look at this MR",
    ]);
  });

  it("falls back to the wake's message when no comment carried it", () => {
    const wake = { ...operatorWork, noteId: undefined, noteBody: undefined };
    expect(noteContextLines(wake)).toEqual([
      "Note id: unknown",
      "Note: @bot-operator have a look at this MR",
    ]);
  });

  it("keeps an empty note body as an empty Note line", () => {
    // `?? ` — not truthiness: a comment cleared to "" still came from a
    // comment, and substituting the message here would invent words.
    const wake = { ...operatorWork, noteBody: "" };
    expect(noteContextLines(wake)).toEqual(["Note id: 61", "Note: "]);
  });
});

describe("operatorMrContextLines", () => {
  it("appends the reply instruction with -R and the MR id", () => {
    expect(
      operatorMrContextLines({
        projectPath: "slopkit/agency",
        mrIid: 47,
        mrId: 4711,
        mrTitle: "Add auth",
        mrUrl: "https://gitlab.example/slopkit/agency/-/merge_requests/47",
        author: "alice",
      }).slice(4),
    ).toEqual([
      "Reply on MR !47 (id 4711) via `glab mr note -R slopkit/agency 47` " +
      "(the checkout is not this project, so -R is required).",
    ]);
  });

  it("drops the id suffix when the panel did not fetch one", () => {
    expect(
      operatorMrContextLines({ projectPath: "slopkit/agency", mrIid: 47 })[4],
    ).toBe(
      "Reply on MR !47 via `glab mr note -R slopkit/agency 47` " +
        "(the checkout is not this project, so -R is required).",
    );
  });
});

describe("stewardMentionPrompt", () => {
  it("opens with the override, names the MR, and ends with the human's words", () => {
    const prompt = stewardMentionPrompt(stewardWork, "please sweep");
    expect(prompt).toBe(
      [
        "Steward mention override: ignore the daily review mode and act on this MR mention.",
        "Reply on MR !7 (id 900) via `glab mr note -R slopkit/child 7` " +
        "(the checkout is slopkit/agency, so -R is required).",
        "Project: slopkit/child",
        "MR title: Add auth",
        "MR URL: https://gitlab.example/slopkit/child/-/merge_requests/7",
        "Author: alice",
        "Note id: 12",
        "Note: @bot-steward please sweep",
      ].join("\n") + "\n\nplease sweep",
    );
  });
});

describe("indexerMentionPrompt", () => {
  it("opens with the correction rule, then the MR and note lines", () => {
    const prompt = indexerMentionPrompt(indexerWork, "the page is wrong");
    expect(prompt).toBe(
      [
        "Indexer mention: a human corrected this project's knowledge base.",
        "Check the claim against this project's code, then fix the page or defend what it says with evidence. Do not change this MR's status and do not merge it.",
        "Reply on MR !7 (id 900) via `glab mr note -R slopkit/child 7`.",
        "Project: slopkit/child",
        "MR title: Add auth",
        "MR URL: https://gitlab.example/slopkit/child/-/merge_requests/7",
        "Author: alice",
        "Note id: 12",
        "Note: @bot-indexer the page is wrong",
      ].join("\n") + "\n\nthe page is wrong",
    );
  });
});

describe("operatorMentionPrompt", () => {
  it("carries the MR context and the chat-stack checkout note", () => {
    const prompt = operatorMentionPrompt(operatorWork, "please look");
    expect(prompt).toContain("Project: slopkit/agency");
    expect(prompt).toContain("MR title: Add auth");
    expect(prompt).toContain(
      "MR URL: https://gitlab.example/slopkit/agency/-/merge_requests/47",
    );
    expect(prompt).toContain("Author: alice");
    expect(prompt).toContain("Note id: 61");
    expect(prompt).toContain("Note: @bot-operator have a look at this MR");
    expect(prompt).toContain("glab mr note -R slopkit/agency 47");
    expect(prompt).toContain("slopkit/chat-stack");
    expect(prompt.trimEnd().endsWith("please look")).toBe(true);
  });

  it("carries the note lines exactly once, in the mention order", () => {
    // The regression this pins: the MR block and the note lines come from two
    // helpers, so neither may appear twice and neither may be dropped. The
    // human's own words are the part a session cannot work without.
    const prompt = operatorMentionPrompt(operatorWork, "please look");
    const count = (needle: string) => prompt.split(needle).length - 1;
    expect(count("Note id: 61")).toBe(1);
    expect(count("Note: @bot-operator have a look at this MR")).toBe(1);
    expect(count("Project: slopkit/agency")).toBe(1);
    expect(count("Author: alice")).toBe(1);
    const order = [
      "MR title: Add auth",
      "glab mr note -R slopkit/agency 47",
      "Note id: 61",
      "Note: @bot-operator",
    ].map((needle) => prompt.indexOf(needle));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("keeps the note lines on a wake that has no note body", () => {
    // A status::* transition reaches the operator without a note; the message
    // is then the wake's own text, and it still has to be in the prompt.
    const wake = { ...operatorWork, noteId: undefined, noteBody: undefined };
    const prompt = operatorMentionPrompt(wake, "please look");
    expect(prompt).toContain("Note id: unknown");
    expect(prompt).toContain("Note: @bot-operator have a look at this MR");
  });
});

describe("mrPayload", () => {
  it("carries the conversation, the wake markers and the message", () => {
    const payload = mrPayload(operatorWork, "please look");
    expect(payload).toEqual({
      conversationId: "kit-mr-4711-operator",
      projectId: "102",
      mrIid: 47,
      mrId: 4711,
      role: "operator",
      mode: "agent",
      projectPath: "slopkit/agency",
      namespace: "slopkit",
      wakeOrigin: "agent",
      wakeExpectsReply: false,
      message: "please look",
      noteId: 61,
      noteBody: "@bot-operator have a look at this MR",
      author: "alice",
      mrTitle: "Add auth",
      mrUrl: "https://gitlab.example/slopkit/agency/-/merge_requests/47",
    });
  });

  it("keeps noteId null for a commentless wake and leaves an empty body out", () => {
    const wake = { ...operatorWork, noteId: undefined, noteBody: "" };
    const payload = mrPayload(wake, "please look");
    expect(payload).toHaveProperty("noteId", null);
    expect(payload).not.toHaveProperty("noteBody");
  });

  it("adds the optional work-item fields only when the work item has them", () => {
    const wake: AgentWork = {
      projectId: "42",
      mrIid: 3,
      mrId: 1001,
      role: "developer",
      message: "please deepen auth",
      reason: "human_note",
      mode: "agent",
    };
    expect(mrPayload(wake, wake.message)).toEqual({
      conversationId: "kit-mr-1001-developer",
      projectId: "42",
      mrIid: 3,
      mrId: 1001,
      role: "developer",
      mode: "agent",
      wakeOrigin: "agent",
      wakeExpectsReply: true,
      message: "please deepen auth",
      noteId: null,
    });
  });

  it("defaults the mode to agent and the origin to the mode", () => {
    const wake = { ...operatorWork, mode: undefined };
    const payload = mrPayload(wake, "please look");
    expect(payload).toHaveProperty("mode", "agent");
    expect(payload).toHaveProperty("conversationId", "kit-mr-4711-operator");
  });
});
