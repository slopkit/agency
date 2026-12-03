import { describe, expect, it } from "vitest";
import {
  byCreatedAt,
  diffNoteLocation,
  mapCommits,
  mapDiscussionNotes,
  mapLabelEvents,
  mapMrSnapshot,
  toLabelEvent,
} from "./mr-context-rows.ts";

describe("diffNoteLocation", () => {
  it("formats path:line from new_path/new_line", () => {
    expect(diffNoteLocation({
      new_path: "src/foo.ts",
      old_path: "src/foo.ts",
      new_line: 42,
      old_line: 40,
    })).toBe("src/foo.ts:42");
  });

  it("formats a line range when start and end differ", () => {
    expect(diffNoteLocation({
      new_path: "src/foo.ts",
      line_range: {
        start: { new_line: 10 },
        end: { new_line: 15 },
      },
    })).toBe("src/foo.ts:10-15");
  });

  it("falls back to old_path:old_line for deletions", () => {
    expect(diffNoteLocation({
      old_path: "gone.ts",
      old_line: 7,
    })).toBe("gone.ts:7");
  });
});

describe("mapLabelEvents", () => {
  it("keeps named adds and removes and carries the actor", () => {
    const rows = mapLabelEvents([
      {
        action: "add",
        label: { name: "status::ready" },
        created_at: "2026-01-01T09:00:00Z",
        user: { username: "kit-planner" },
      },
      {
        action: "remove",
        label: { name: "status::draft" },
        created_at: "2026-01-01T09:00:01Z",
        user: null,
      },
      // An approval row has no label name and no add/remove action.
      { action: "approved", label: null, created_at: "2026-01-01T09:00:02Z" },
      {
        action: "update",
        label: { name: "status::ready" },
        created_at: "2026-01-01T09:00:03Z",
      },
    ]);
    expect(rows).toEqual([
      {
        action: "add",
        label: "status::ready",
        createdAt: "2026-01-01T09:00:00Z",
        user: { username: "kit-planner" },
      },
      {
        action: "remove",
        label: "status::draft",
        createdAt: "2026-01-01T09:00:01Z",
        user: null,
      },
    ]);
  });

  it("projects the tool-facing row down without the actor", () => {
    expect(
      toLabelEvent({
        action: "add",
        label: "status::ready",
        createdAt: "2026-01-01T09:00:00Z",
        user: { username: "kit-planner" },
      }),
    ).toEqual({
      action: "add",
      label: "status::ready",
      createdAt: "2026-01-01T09:00:00Z",
    });
  });
});

describe("byCreatedAt", () => {
  it("orders both ways on the same comparator", () => {
    const rows = [
      { createdAt: "2026-01-02T00:00:00Z", id: "b" },
      { createdAt: "2026-01-01T00:00:00Z", id: "a" },
      { createdAt: "2026-01-03T00:00:00Z", id: "c" },
    ];
    expect(byCreatedAt(rows, "oldest").map((r) => r.id)).toEqual(["a", "b", "c"]);
    expect(byCreatedAt(rows, "newest").map((r) => r.id)).toEqual(["c", "b", "a"]);
    // A copy, never the caller's array.
    expect(rows.map((r) => r.id)).toEqual(["b", "a", "c"]);
  });
});

describe("mapDiscussionNotes", () => {
  it("flattens discussions, newest first, with diff locations", () => {
    const notes = mapDiscussionNotes([
      {
        notes: [
          {
            id: 1,
            body: "earlier",
            created_at: "2026-01-01T00:00:00Z",
            author: { username: "alice" },
          },
          {
            id: 2,
            body: "later",
            created_at: "2026-01-02T00:00:00Z",
            author: { username: "kit-developer" },
            position: { new_path: "src/foo.ts", new_line: 42 },
          },
        ],
      },
      {
        notes: [
          {
            id: 3,
            body: "system",
            created_at: "2026-01-03T00:00:00Z",
            system: true,
          },
        ],
      },
    ]);
    expect(notes.map((n) => n.id)).toEqual([3, 2, 1]);
    expect(notes[1]).toMatchObject({
      body: "later",
      author: "kit-developer",
      location: "src/foo.ts:42",
    });
  });
});

describe("mapMrSnapshot", () => {
  it("defaults missing fields and keeps a web url when GitLab sent one", () => {
    expect(mapMrSnapshot({ title: null, labels: null, description: null }))
      .toEqual({ title: "", labels: [], description: "" });
    expect(
      mapMrSnapshot({
        title: "One reader",
        labels: ["kit::task"],
        description: "d",
        web_url: "https://gitlab.example/mr/266",
      }),
    ).toEqual({
      title: "One reader",
      labels: ["kit::task"],
      description: "d",
      webUrl: "https://gitlab.example/mr/266",
    });
  });
});

describe("mapCommits", () => {
  it("maps GitLab's snake_case row to the prompt's shape", () => {
    expect(
      mapCommits([
        {
          short_id: "86903cab",
          title: "plan: deepen",
          authored_date: "2026-11-28T14:53:42.000+00:00",
          author_name: "Hermione",
        },
      ]),
    ).toEqual([
      {
        shortId: "86903cab",
        title: "plan: deepen",
        authoredDate: "2026-11-28T14:53:42.000+00:00",
        authorName: "Hermione",
      },
    ]);
  });
});
