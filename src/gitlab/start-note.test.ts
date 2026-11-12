import { describe, expect, it } from "vitest";
import { START_NOTE_MARKER, isStartNote, startNoteBody } from "./start-note.ts";

describe("start note", () => {
  it("marks the body invisibly and keeps the sentence as written", () => {
    const body = startNoteBody("Rework the preflight anchor.  ");
    expect(body).toBe(
      `Rework the preflight anchor.\n\n${START_NOTE_MARKER}`,
    );
    expect(isStartNote(body)).toBe(true);
  });

  it("does not add the mark twice", () => {
    const once = startNoteBody("Rework the anchor.");
    expect(startNoteBody(once)).toBe(once);
  });

  it("does not mistake a real report or the session footer for a start note", () => {
    expect(isStartNote("Pushed abc1234 and moved to ready-for-review.")).toBe(
      false,
    );
    expect(isStartNote("A summary.\n\n<!-- kit-session -->")).toBe(false);
  });
});
