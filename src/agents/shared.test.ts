import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { stewardInitialDataSchema } from "./shared.ts";

describe("stewardInitialDataSchema", () => {
  it("accepts a daily event", () => {
    const parsed = v.parse(stewardInitialDataSchema, {
      projectId: "1", role: "steward", date: "2026-10-03", mode: "daily",
    });
    expect(parsed.mode).toBe("daily");
  });
  it("accepts a mention event with MR context", () => {
    const parsed = v.parse(stewardInitialDataSchema, {
      projectId: "1", role: "steward", date: "2026-10-03", mode: "mention",
      mrIid: 7, mrId: 900, noteId: 12, author: "alice",
    });
    expect(parsed.mrIid).toBe(7);
  });
});
