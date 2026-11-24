import { describe, expect, it } from "vitest";
import {
  buildWindow,
  classifyUserRecord,
  normaliseStreamPath,
  parseCursor,
  toolInputText,
  transcriptOutput,
  type QueryFn,
  type StreamRecord,
} from "./transcript-window.ts";

function user(seq: number, index: number, messageId: string, text: string): StreamRecord {
  return {
    seq,
    index,
    type: "user_message",
    record: { type: "user_message", messageId, content: text },
  };
}

function record(
  seq: number,
  index: number,
  type: string,
  body: Record<string, unknown>,
): StreamRecord {
  return { seq, index, type, record: { type, ...body } };
}

describe("classifyUserRecord", () => {
  it("treats a turn typed into the UI as a person", () => {
    expect(classifyUserRecord({ messageId: "entry_direct_9", content: "hi" })).toEqual({
      kind: "human",
      text: "hi",
    });
  });

  it("reads a note wake as the person's comment", () => {
    const text = [
      "Project: slopkit/agency",
      "MR title: A thing",
      "Note id: 12",
      "Note: why did we drop the TS rules?",
    ].join("\n");
    expect(classifyUserRecord({ messageId: "entry_dispatch_3", content: text })).toEqual({
      kind: "human",
      text: "why did we drop the TS rules?",
    });
  });

  it("treats a scheduled wake with no note as machinery", () => {
    const text = "Daily janitor survey for 2026-11-20. Survey this project.";
    expect(classifyUserRecord({ messageId: "entry_dispatch_4", content: text }).kind).toBe(
      "wake",
    );
  });

  it("reads text out of a part array", () => {
    expect(
      classifyUserRecord({
        messageId: "entry_direct_1",
        content: [{ type: "text", text: "hello " }, { type: "text", text: "world" }],
      }).text,
    ).toBe("hello world");
  });
});

describe("parseCursor", () => {
  it("parses a line id and defaults to the head", () => {
    expect(parseCursor("12.3")).toEqual({ seq: 12, index: 3 });
    expect(parseCursor("12")).toEqual({ seq: 12, index: 0 });
    expect(parseCursor(undefined)).toEqual({ seq: 0, index: 0 });
    expect(parseCursor("nonsense")).toEqual({ seq: 0, index: 0 });
  });
});

describe("buildWindow", () => {
  it("opens on the human turn and closes before the next one", () => {
    const records = [
      record(1, 0, "assistant_text_delta", { delta: "before any person" }),
      user(2, 0, "entry_direct_1", "why rust?"),
      record(2, 1, "assistant_tool_call", { name: "rg", input: { pattern: "rust" } }),
      record(2, 2, "tool_outcome", { output: "x".repeat(4096) }),
      record(2, 3, "assistant_text_delta", { delta: "Because of the GC cliff." }),
      user(3, 0, "entry_direct_2", "and the tests?"),
    ];
    const window = buildWindow(records, { path: "agents/planner/c1" });
    expect(window.start).toBe("2.0");
    expect(window.next).toBe("3.0");
    expect(window.lines[0]).toBe("L2.0 [human] why rust?");
    expect(window.lines.some((line) => line.startsWith("L2.1 [tool] rg "))).toBe(true);
    expect(window.lines.some((line) => line.includes("out:2.2"))).toBe(true);
    expect(window.lines.at(-1)).toBe("L2.3 [text] Because of the GC cliff.");
  });

  it("coalesces streamed text into one line", () => {
    const records = [
      user(1, 0, "entry_direct_1", "go"),
      record(1, 1, "assistant_text_delta", { delta: "one " }),
      record(1, 2, "assistant_text_delta", { delta: "two" }),
      record(1, 3, "assistant_text_delta", { delta: " three" }),
    ];
    const window = buildWindow(records, { path: "agents/x/c" });
    expect(window.lines).toEqual(["L1.0 [human] go", "L1.1 [text] one two three"]);
  });

  it("truncates a tool input to the budget and keeps the output reference", () => {
    const records = [
      user(1, 0, "entry_direct_1", "search"),
      record(1, 1, "assistant_tool_call", { name: "grep", input: "a".repeat(500) }),
      record(1, 2, "tool_outcome", { output: "found" }),
    ];
    const window = buildWindow(records, { path: "agents/x/c" });
    const toolLine = window.lines.find((line) => line.startsWith("L1.1"))!;
    const inputPart = toolLine.split("[tool] grep ")[1]!.split(" → ")[0]!;
    expect(inputPart.length).toBeLessThanOrEqual(100);
    expect(toolLine).toContain("→ out:1.1");
  });

  it("stops at the line limit and points at the record it stopped on", () => {
    const records = [user(1, 0, "entry_direct_1", "go")];
    for (let i = 1; i <= 30; i += 1) {
      records.push(record(1, i, "assistant_tool_call", { name: `t${i}`, input: "" }));
    }
    const window = buildWindow(records, { path: "agents/x/c", maxLines: 5 });
    expect(window.lines).toHaveLength(5);
    expect(window.next).toBe("1.5");
  });

  it("reports no window when no person speaks after the cursor", () => {
    const records = [record(1, 0, "assistant_text_delta", { delta: "only machine text" })];
    const window = buildWindow(records, { path: "agents/x/c" });
    expect(window).toMatchObject({ start: null, next: null, lines: [] });
  });

  it("starts from the cursor rather than the head", () => {
    const records = [
      user(1, 0, "entry_direct_1", "first"),
      user(5, 0, "entry_direct_2", "second"),
    ];
    const window = buildWindow(records, {
      path: "agents/x/c",
      cursor: parseCursor("1.1"),
    });
    expect(window.start).toBe("5.0");
    expect(window.lines).toEqual(["L5.0 [human] second"]);
  });

  it("continues after the last record when the read limit cut the stream", () => {
    const records = [user(1, 0, "entry_direct_1", "go")];
    const window = buildWindow(records, { path: "agents/x/c", more: true });
    expect(window.next).toBe("1.1");
  });
});

describe("toolInputText", () => {
  it("reads whichever field the runtime used", () => {
    expect(toolInputText({ input: "a" })).toBe("a");
    expect(toolInputText({ args: { b: 1 } })).toBe('{"b":1}');
    expect(toolInputText({ arguments: { c: 2 } })).toBe('{"c":2}');
    expect(toolInputText({})).toBe("");
  });
});

describe("normaliseStreamPath", () => {
  it("rejects anything that is not a stream path", () => {
    expect(normaliseStreamPath("agents/indexer/abc")).toBe("agents/indexer/abc");
    expect(typeof normaliseStreamPath("indexer/abc")).toBe("object");
    expect(typeof normaliseStreamPath("")).toBe("object");
  });
});

describe("transcriptOutput", () => {
  const batch = JSON.stringify([
    { type: "assistant_tool_call", name: "rg", input: "x" },
    { type: "tool_outcome", output: "the full output" },
  ]);
  const query: QueryFn = async () => ({ rows: [{ seq: 7, data: batch }] });

  it("re-reads the record the reference names", async () => {
    const out = await transcriptOutput(query, {
      path: "agents/indexer/c1",
      ref: "out:7.1",
    });
    expect(out.error).toBe("");
    expect(out.text).toBe("the full output");
  });

  it("explains an unreadable reference", async () => {
    const out = await transcriptOutput(query, {
      path: "agents/indexer/c1",
      ref: "7",
    });
    expect(out.error).toMatch(/Not an output reference/);
  });
});
