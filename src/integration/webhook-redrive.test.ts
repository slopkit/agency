import { describe, expect, it } from "vitest";
import { HUMAN } from "../gitlab/labels.ts";
import {
  classifyRefusedEvent,
  foldOutcomeReason,
  planRefusedRedrives,
  refusedEntry,
  type RefusedEntry,
} from "./webhook-redrive.ts";

function label(name: string) {
  return { id: 1, title: name, color: "#ffffff" };
}

function mrUpdate(input: {
  iid?: number;
  before?: string[];
  after?: string[];
  changes?: unknown;
  action?: string;
  attrsLabels?: unknown;
  topLabels?: unknown;
}) {
  const attrs: Record<string, unknown> = {
    action: input.action ?? "update",
    iid: input.iid ?? 12,
  };
  if ("attrsLabels" in input) attrs.labels = input.attrsLabels;
  else if (input.after) attrs.labels = input.after.map(label);
  const payload: Record<string, unknown> = {
    object_kind: "merge_request",
    object_attributes: attrs,
  };
  if ("topLabels" in input) payload.labels = input.topLabels;
  if (input.changes !== undefined) payload.changes = input.changes;
  else if (input.before && input.after) {
    payload.changes = {
      labels: {
        previous: input.before.map(label),
        current: input.after.map(label),
      },
    };
  }
  return payload;
}

describe("classifyRefusedEvent", () => {
  it("names the role from the post-change labels of a kit/status edge", () => {
    const verdict = classifyRefusedEvent(mrUpdate({
      before: ["kit::task", "status::in-progress"],
      after: ["kit::task", "status::ready-for-review"],
    }));
    expect(verdict).toEqual({
      kind: "candidate",
      mrIid: 12,
      role: "reviewer",
      labels: ["kit::task", "status::ready-for-review"],
    });
  });

  it("reads string labels and changes.current when attributes carry none", () => {
    const verdict = classifyRefusedEvent({
      object_kind: "merge_request",
      object_attributes: { action: "update", iid: 3 },
      changes: {
        labels: {
          previous: ["kit::task", "status::ready"],
          current: ["kit::task", "status::in-progress"],
        },
      },
    });
    expect(verdict).toMatchObject({ kind: "candidate", role: "developer" });
  });

  it("ignores pipeline, note, merge and close deliveries", () => {
    expect(classifyRefusedEvent({
      object_kind: "pipeline",
      merge_request: { iid: 3 },
    })).toBeNull();
    expect(classifyRefusedEvent({
      object_kind: "note",
      merge_request: { iid: 3, labels: [label("kit::task")] },
    })).toBeNull();
    expect(classifyRefusedEvent(mrUpdate({
      action: "merge",
      before: ["kit::task", "status::ready"],
      after: ["kit::task"],
    }))).toBeNull();
    expect(classifyRefusedEvent({ oversize: true })).toBeNull();
  });

  it("names a description-only update as no kit/status label change", () => {
    expect(classifyRefusedEvent(mrUpdate({
      after: ["kit::task", "status::ready"],
      changes: { updated_at: { previous: "a", current: "b" } },
    }))).toEqual({
      kind: "skip",
      mrIid: 12,
      role: null,
      reason: "no kit/status label change",
    });
    expect(classifyRefusedEvent(mrUpdate({
      before: ["kit::task", "status::ready", "priority::high"],
      after: ["kit::task", "status::ready", "priority::low"],
    }))).toEqual({
      kind: "skip",
      mrIid: 12,
      role: null,
      reason: "no kit/status label change",
    });
  });

  it("names the skip when the post-change labels carry no role", () => {
    expect(classifyRefusedEvent(mrUpdate({
      before: ["kit::spec", "status::draft"],
      after: ["kit::spec", "status::ready"],
    }))).toEqual({
      kind: "skip",
      mrIid: 12,
      role: null,
      reason: "no role",
    });
  });

  it("names a person's stop as the skip reason", () => {
    expect(classifyRefusedEvent(mrUpdate({
      before: ["kit::task", "status::ready"],
      after: ["kit::task", "status::ready-for-review", "human::question"],
    }))).toEqual({
      kind: "skip",
      mrIid: 12,
      role: "reviewer",
      reason: "human::question",
    });
    expect(classifyRefusedEvent(mrUpdate({
      before: ["kit::task", "status::ready"],
      after: ["kit::task", "status::blocked"],
    }))).toEqual({
      kind: "skip",
      mrIid: 12,
      role: null,
      reason: "status::blocked",
    });
  });

  it("skips a payload it cannot read instead of guessing", () => {
    expect(classifyRefusedEvent(mrUpdate({
      after: ["kit::task", "status::ready"],
      changes: { labels: { previous: [], current: "broken" } },
    }))).toEqual({
      kind: "skip",
      mrIid: 12,
      role: null,
      reason: "label change unreadable",
    });
    expect(classifyRefusedEvent(mrUpdate({
      changes: { updated_at: {} },
    }))).toEqual({
      kind: "skip",
      mrIid: 12,
      role: null,
      reason: "labels unreadable",
    });
  });
});

describe("refusedEntry", () => {
  it("carries the event id and project identity", () => {
    expect(refusedEntry({
      projectId: "1005",
      project: "slopkit/mob",
      hookId: 672,
      event: {
        id: 85531,
        created_at: "2026-12-17T02:23:03Z",
        request_data: mrUpdate({
          before: ["kit::task", "status::in-progress"],
          after: ["kit::task", "status::ready-for-review"],
        }),
      },
    })).toEqual({
      projectId: "1005",
      project: "slopkit/mob",
      hookId: 672,
      eventId: 85531,
      eventAt: "2026-12-17T02:23:03Z",
      mrIid: 12,
      role: "reviewer",
    });
  });
});

function entry(overrides: Partial<RefusedEntry> = {}): RefusedEntry {
  return {
    projectId: "1005",
    project: "slopkit/mob",
    hookId: 672,
    eventId: 1,
    eventAt: "2026-12-17T02:00:00Z",
    mrIid: 12,
    role: "reviewer",
    ...overrides,
  };
}

describe("planRefusedRedrives", () => {
  it("keeps the newest of duplicate events for one project, MR and role", () => {
    const plan = planRefusedRedrives({
      maintenanceProjectId: "102",
      entries: [
        entry({ eventId: 1, eventAt: "2026-12-17T01:00:00Z" }),
        entry({ eventId: 2, eventAt: "2026-12-17T02:00:00Z" }),
      ],
    });
    expect(plan.drives.map((e) => e.eventId)).toEqual([2]);
    expect(plan.entries).toHaveLength(1);
  });

  it("drops an older event when the newer one waits on a person", () => {
    const plan = planRefusedRedrives({
      maintenanceProjectId: "102",
      entries: [
        entry({ eventId: 1, eventAt: "2026-12-17T01:00:00Z" }),
        entry({
          eventId: 2,
          eventAt: "2026-12-17T02:00:00Z",
          skipReason: HUMAN.question,
        }),
      ],
    });
    expect(plan.drives).toEqual([]);
    expect(plan.entries).toHaveLength(1);
    expect(plan.entries[0]).toMatchObject({
      eventId: 2,
      disposition: "skip",
      reason: HUMAN.question,
    });
  });

  it("leaves the maintenance project to stalled-merges", () => {
    const plan = planRefusedRedrives({
      maintenanceProjectId: "102",
      entries: [
        entry({ projectId: "102", project: "slopkit/agency", eventId: 1 }),
        entry({ projectId: "1005", project: "slopkit/mob", eventId: 2 }),
      ],
    });
    const maintenance = plan.entries.find((e) => e.projectId === "102");
    expect(maintenance).toMatchObject({
      disposition: "skip",
      reason: "left to stalled-merges",
    });
    expect(plan.drives.map((e) => e.projectId)).toEqual(["1005"]);
  });

  it("binds the maintenance exclusion to an explicit project id", () => {
    const plan = planRefusedRedrives({
      maintenanceProjectId: null,
      entries: [entry({ projectId: "102", project: "slopkit/agency" })],
    });
    expect(plan.drives).toHaveLength(1);
  });

  it("caps the night at three newest drives and defers the rest", () => {
    const plan = planRefusedRedrives({
      maintenanceProjectId: "102",
      entries: [
        entry({ eventId: 1, eventAt: "2026-12-17T01:00:00Z", mrIid: 11 }),
        entry({ eventId: 4, eventAt: "2026-12-17T04:00:00Z", mrIid: 14 }),
        entry({ eventId: 2, eventAt: "2026-12-17T02:00:00Z", mrIid: 12 }),
        entry({ eventId: 3, eventAt: "2026-12-17T03:00:00Z", mrIid: 13 }),
      ],
    });
    expect(plan.drives.map((e) => e.mrIid)).toEqual([14, 13, 12]);
    const deferred = plan.entries.filter((e) => e.disposition === "deferred");
    expect(deferred).toHaveLength(1);
    expect(deferred[0]).toMatchObject({
      mrIid: 11,
      reason: "cap of 3 reached",
    });
  });

  it("does not spend a slot on a named skip", () => {
    const plan = planRefusedRedrives({
      maintenanceProjectId: "102",
      entries: [
        entry({
          eventId: 9,
          eventAt: "2026-12-17T09:00:00Z",
          mrIid: 19,
          role: null,
          skipReason: "no role",
        }),
        entry({ eventId: 2, eventAt: "2026-12-17T02:00:00Z", mrIid: 12 }),
        entry({ eventId: 1, eventAt: "2026-12-17T01:00:00Z", mrIid: 11 }),
      ],
    });
    expect(plan.drives.map((e) => e.mrIid)).toEqual([12, 11]);
    expect(plan.entries[0]).toMatchObject({
      disposition: "skip",
      reason: "no role",
    });
  });
});

describe("foldOutcomeReason", () => {
  it("folds newlines to one line and scrubs the token", () => {
    expect(foldOutcomeReason("  guard one\nline two\t secret-token  ", "secret-token"))
      .toBe("guard one line two [redacted]");
  });

  it("bounds a very long reason", () => {
    expect(foldOutcomeReason("x".repeat(500)).length).toBe(200);
  });
});
