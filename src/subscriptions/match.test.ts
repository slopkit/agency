import { describe, expect, it } from "vitest";
import { matchSubscription } from "./match.ts";
import type { Subscription, SubscriptionEvent } from "./types.ts";

const pipeline = (over: Partial<Subscription> = {}): Subscription => ({
  ownerSession: "agency-operator-c1",
  conversationId: "c1",
  projectId: "42",
  object: "pipeline",
  createdAt: "2026-10-14T00:00:00Z",
  ...over,
});

const ev = (over: Partial<SubscriptionEvent>): SubscriptionEvent => ({
  object_kind: "pipeline",
  projectId: "42",
  ...over,
});

describe("matchSubscription", () => {
  it("matches a pipeline on the same project", () => {
    expect(matchSubscription(pipeline(), ev({}))).toBe(true);
  });

  it("ignores a pipeline on another project", () => {
    expect(matchSubscription(pipeline(), ev({ projectId: "99" }))).toBe(false);
  });

  it("honours a pinned pipeline ref", () => {
    const sub = pipeline({ ref: "main" });
    expect(matchSubscription(sub, ev({ ref: "main" }))).toBe(true);
    expect(matchSubscription(sub, ev({ ref: "release" }))).toBe(false);
    expect(matchSubscription(sub, ev({}))).toBe(false); // no ref in the event
  });

  it("a pipeline sub never matches a merge_request", () => {
    expect(
      matchSubscription(pipeline(), ev({ object_kind: "merge_request", mrIid: 12 })),
    ).toBe(false);
  });

  it("matches an mr by iid and rejects the wrong iid", () => {
    const sub = pipeline({ object: "mr", mrIid: 12 });
    expect(
      matchSubscription(sub, ev({ object_kind: "merge_request", mrIid: 12 })),
    ).toBe(true);
    expect(
      matchSubscription(sub, ev({ object_kind: "merge_request", mrIid: 13 })),
    ).toBe(false);
  });

  it("an mr sub with no iid matches any mr on the project", () => {
    const sub = pipeline({ object: "mr" });
    expect(
      matchSubscription(sub, ev({ object_kind: "merge_request", mrIid: 7 })),
    ).toBe(true);
  });

  it("all matches both kinds and never push/note/issue", () => {
    const sub = pipeline({ object: "all" });
    expect(matchSubscription(sub, ev({}))).toBe(true);
    expect(
      matchSubscription(sub, ev({ object_kind: "merge_request", mrIid: 1 })),
    ).toBe(true);
    for (const kind of ["push", "note", "issue"]) {
      expect(matchSubscription(sub, ev({ object_kind: kind }))).toBe(false);
    }
  });

  it("all never matches push/note/issue even with a matching project", () => {
    const sub = pipeline({ object: "all" });
    for (const kind of ["push", "note", "issue"]) {
      expect(
        matchSubscription(sub, ev({ object_kind: kind, projectId: "42" })),
      ).toBe(false);
    }
  });
});
