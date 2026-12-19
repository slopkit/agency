import { describe, expect, it } from "vitest";
import { gitLabEvent } from "../forge/gitlab-events.ts";
import {
  buildSubscriptionPrompt,
  matchingSubscriptions,
  subscriptionFacts,
} from "./subscription.ts";
import type { Subscription } from "../subscriptions/types.ts";

describe("subscriptionFacts", () => {
  it("returns null for kinds a subscription cannot match", () => {
    expect(subscriptionFacts(gitLabEvent({ object_kind: "push" }), "42")).toBeNull();
    expect(subscriptionFacts(gitLabEvent({ object_kind: "note" }), "42")).toBeNull();
    expect(subscriptionFacts(gitLabEvent({}), "42")).toBeNull();
  });

  it("reads a pipeline's id, status, url, and ref", () => {
    const facts = subscriptionFacts(gitLabEvent({
      object_kind: "pipeline",
      ref: "main",
      object_attributes: {
        id: 1234,
        pipeline_id: 1234,
        status: "failed",
        url: "https://gitlab.example/g/p/pipelines/1234",
      },
    }), "42");
    expect(facts?.object).toBe("pipeline #1234");
    expect(facts?.status).toBe("failed");
    expect(facts?.url).toBe("https://gitlab.example/g/p/pipelines/1234");
    expect(facts?.ref).toBe("main");
    expect(facts?.subscriptionEvent).toEqual({
      object_kind: "pipeline",
      projectId: "42",
      ref: "main",
    });
  });

  it("falls back to the pipeline id when pipeline_id is absent", () => {
    const facts = subscriptionFacts(gitLabEvent({
      object_kind: "pipeline",
      object_attributes: { id: 99, status: "success" },
    }), "42");
    expect(facts?.object).toBe("pipeline #99");
  });

  it("takes an MR's url from the top-level object and ref from target_branch", () => {
    const facts = subscriptionFacts(gitLabEvent({
      object_kind: "merge_request",
      object_attributes: { action: "update", iid: 12, target_branch: "main" },
      merge_request: { web_url: "https://gitlab.example/g/p/-/merge_requests/12" },
    }), "42");
    expect(facts?.object).toBe("MR !12");
    expect(facts?.status).toBe("update");
    expect(facts?.url).toBe("https://gitlab.example/g/p/-/merge_requests/12");
    expect(facts?.ref).toBe("main");
    expect(facts?.subscriptionEvent.mrIid).toBe(12);
  });

  it("carries the actor from the top-level user", () => {
    const facts = subscriptionFacts(gitLabEvent({
      object_kind: "pipeline",
      user: { username: "alice" },
      object_attributes: { id: 1, status: "failed" },
    }), "42");
    expect(facts?.actor).toBe("alice");
  });

  it("falls back to the MR author when the payload has no top-level user", () => {
    const facts = subscriptionFacts(gitLabEvent({
      object_kind: "merge_request",
      object_attributes: { action: "merge", iid: 3 },
      merge_request: { author: { username: "bot-developer" } },
    }), "42");
    expect(facts?.actor).toBe("bot-developer");
  });

  it("prints (unknown) for a missing url, never drops the line", () => {
    const facts = subscriptionFacts(gitLabEvent({
      object_kind: "pipeline",
      object_attributes: { id: 7 },
    }), "42");
    expect(facts?.url).toBe("(unknown)");
    expect(facts?.status).toBe("(unknown)");
  });
});

describe("matchingSubscriptions", () => {
  const sub = (over: Partial<Subscription>): Subscription => ({
    ownerSession: "agency-operator-chat1",
    conversationId: "chat1",
    projectId: "42",
    object: "all",
    createdAt: "2026-10-14T00:00:00Z",
    ...over,
  });

  it("filters to the event's project and kind", () => {
    const subs = [
      sub({ object: "pipeline" }),
      sub({ object: "mr" }),
      sub({ object: "all", projectId: "99" }),
    ];
    const matched = matchingSubscriptions(subs, {
      object_kind: "pipeline",
      projectId: "42",
    });
    // `mr` is the wrong kind; the `all` row is the wrong project.
    expect(matched.map((s) => s.object)).toEqual(["pipeline"]);
  });
});

describe("buildSubscriptionPrompt", () => {
  it("keeps one shape with placeholders for missing values", () => {
    const prompt = buildSubscriptionPrompt({
      projectId: "42",
      object: "pipeline #7",
      status: "(unknown)",
      url: "(unknown)",
    });
    expect(prompt).toContain("Project: (42)");
    expect(prompt).toContain("Ref: (unknown)");
    expect(prompt).toContain("You are subscribed to this object.");
  });

  it("includes the project path when known", () => {
    const prompt = buildSubscriptionPrompt({
      projectPath: "slopkit/agency",
      projectId: "102",
      object: "pipeline #1",
      status: "failed",
      url: "https://example/1",
      ref: "main",
    });
    expect(prompt).toContain("Project: slopkit/agency (102)");
  });
});
