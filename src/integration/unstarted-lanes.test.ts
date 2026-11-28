import { describe, expect, it } from "vitest";
import { roleFromLabels } from "../agents/identities.ts";
import { HUMAN, KIT, STATUS } from "../gitlab/labels.ts";
import { START_NOTE_MARKER } from "../gitlab/start-note.ts";
import { dispatchFailureNote } from "../relay/wake-delivery.ts";
import {
  type LaneCandidate,
  type LaneNote,
  isLaneCandidate,
  reportUnstartedLanes,
  roleDidWorkSince,
  statusClock,
  unstartedLanes,
} from "./unstarted-lanes.ts";

const NOW = new Date("2026-11-16T02:03:00.000Z");
/** `!229`'s shape: opened and left on ready-for-review 18 h before the run. */
const CLOCK = { label: STATUS.readyForReview, at: "2026-11-15T07:21:12.000Z" };

function note(overrides: Partial<LaneNote> & { created_at?: string } = {}): LaneNote {
  return {
    id: 1,
    created_at: "2026-11-15T07:22:00.000Z",
    system: false,
    author: { username: "kit-developer" },
    body: "Deepened the plan and pushed.",
    ...overrides,
  };
}

function candidate(overrides: Partial<LaneCandidate> = {}): LaneCandidate {
  return {
    iid: 229,
    labels: [KIT.refactor, STATUS.readyForReview],
    clock: CLOCK,
    notes: [],
    ...overrides,
  };
}

describe("isLaneCandidate", () => {
  it("accepts a work kind with a status", () => {
    expect(isLaneCandidate([KIT.task, STATUS.readyForReview])).toBe(true);
    expect(isLaneCandidate([KIT.refactor, STATUS.ready])).toBe(true);
  });

  it("refuses a status with no work kind, and a kind with no status", () => {
    expect(isLaneCandidate([STATUS.readyForReview])).toBe(false);
    expect(isLaneCandidate([KIT.task])).toBe(false);
  });

  it("refuses the two labels that say a person is holding it", () => {
    expect(isLaneCandidate([KIT.task, STATUS.approved, HUMAN.question])).toBe(
      false,
    );
    expect(isLaneCandidate([KIT.task, STATUS.blocked])).toBe(false);
  });

  it("keeps a status this package does not know", () => {
    // The namespace decides, not a membership test: a status added on the
    // GitLab side still says who owes the next move.
    expect(isLaneCandidate([KIT.task, "status::something-new"])).toBe(true);
  });
});

describe("statusClock", () => {
  const events = [
    { action: "add" as const, label: STATUS.ready, createdAt: "2026-11-14T09:00:00.000Z" },
    {
      action: "add" as const,
      label: STATUS.readyForReview,
      createdAt: CLOCK.at,
    },
  ];

  it("takes the newest add of a status the MR still carries", () => {
    expect(statusClock([KIT.refactor, STATUS.readyForReview], events)).toEqual(
      CLOCK,
    );
  });

  it("ignores a status the MR no longer carries", () => {
    expect(statusClock([KIT.refactor, STATUS.ready], events)).toEqual({
      label: STATUS.ready,
      at: "2026-11-14T09:00:00.000Z",
    });
  });

  it("ignores removals and non-status labels", () => {
    expect(
      statusClock([KIT.refactor, STATUS.readyForReview], [
        ...events,
        { action: "remove", label: STATUS.readyForReview, createdAt: "2026-11-15T08:00:00.000Z" },
        { action: "add", label: KIT.docs, createdAt: "2026-11-15T09:00:00.000Z" },
      ]),
    ).toEqual(CLOCK);
  });

  it("is null when no add was recorded for the status it carries", () => {
    expect(statusClock([KIT.refactor, STATUS.readyForReview], [])).toBeNull();
  });

  it("names the newer label when two statuses are carried", () => {
    const both = [
      ...events,
      {
        action: "add" as const,
        label: STATUS.approved,
        createdAt: "2026-11-15T12:00:00.000Z",
      },
    ];
    const labels = [KIT.refactor, STATUS.readyForReview, STATUS.approved];
    const clock = statusClock(labels, both);
    expect(clock?.label).toBe(STATUS.approved);
    const [finding] = unstartedLanes([candidate({ labels, clock, notes: [] })], NOW, 12)
      .findings;
    expect(finding?.statusLabel).toBe(STATUS.approved);
    expect(finding?.ageHours).toBe(14);
  });
});

describe("roleDidWorkSince", () => {
  it("counts a report note authored by the role after the clock", () => {
    expect(roleDidWorkSince([note()], "developer", CLOCK.at)).toBe(true);
  });

  it("ignores a report note from another role", () => {
    expect(
      roleDidWorkSince(
        [note({ author: { username: "kit-planner" } })],
        "developer",
        CLOCK.at,
      ),
    ).toBe(false);
  });

  it("ignores a note older than the clock", () => {
    expect(
      roleDidWorkSince(
        [note({ created_at: "2026-11-15T07:21:00.000Z" })],
        "developer",
        CLOCK.at,
      ),
    ).toBe(false);
  });

  it("ignores a system note and the role's start note", () => {
    expect(
      roleDidWorkSince(
        [note({ system: true })],
        "developer",
        CLOCK.at,
      ),
    ).toBe(false);
    expect(
      roleDidWorkSince(
        [
          note({
            body: `👀 Developer picked this up.\n\n${START_NOTE_MARKER}`,
          }),
        ],
        "developer",
        CLOCK.at,
      ),
    ).toBe(false);
  });

  it("ignores the relay's failure sentence even when the role authored it", () => {
    // The poster falls back to the documenter token and then the bot token, so
    // a note about the tester's refused wake can be authored as the tester.
    expect(
      roleDidWorkSince(
        [
          note({
            author: { username: "kit-tester" },
            body: dispatchFailureNote("tester", "Flue service ready timeout"),
          }),
        ],
        "tester",
        CLOCK.at,
      ),
    ).toBe(false);
  });

  it("still counts a real note from the same role in the same thread", () => {
    expect(
      roleDidWorkSince(
        [
          note(),
          note({
            id: 2,
            body: dispatchFailureNote("developer", "trigger failed status=503"),
          }),
        ],
        "developer",
        CLOCK.at,
      ),
    ).toBe(true);
  });
});

describe("unstartedLanes", () => {
  it("names !229: ready-for-review 18 h, only the refusal note since", () => {
    const report = unstartedLanes(
      [
        candidate({
          notes: [
            note({
              id: 2,
              created_at: "2026-11-15T07:32:14.000Z",
              author: { username: "kit-developer" },
              body: dispatchFailureNote(
                "developer",
                "trigger failed name=agency-102-229-developer status=503",
              ),
            }),
          ],
        }),
      ],
      NOW,
      12,
    );
    expect(report.findings).toEqual([
      {
        iid: 229,
        statusLabel: STATUS.readyForReview,
        clockAt: "2026-11-15T07:21:12.000Z",
        role: "reviewer",
        ageHours: 18,
      },
    ]);
    expect(report.unjudged).toEqual([]);
  });

  it("names an approved task whose only note is the refusal of the tester's wake", () => {
    const report = unstartedLanes(
      [
        candidate({
          labels: [KIT.task, STATUS.approved],
          clock: { label: STATUS.approved, at: "2026-11-15T07:00:00.000Z" },
          notes: [
            note({
              created_at: "2026-11-15T07:05:00.000Z",
              author: { username: "kit-tester" },
              body: dispatchFailureNote("tester", "no visible reply within 120s"),
            }),
          ],
        }),
      ],
      NOW,
      12,
    );
    expect(report.findings[0]?.role).toBe("tester");
  });

  it("clears a role that posted a report note after the clock", () => {
    // The label names the reviewer here, so only a reviewer note answers it.
    expect(
      unstartedLanes(
        [candidate({ notes: [note({ author: { username: "kit-reviewer" } })] })],
        NOW,
        12,
      ).findings,
    ).toEqual([]);
    // The developer's note does not: a detour that sent another role leaves the
    // role the label names unasked, which is the stall in question.
    expect(
      unstartedLanes([candidate({ notes: [note()] })], NOW, 12).findings,
    ).toHaveLength(1);
  });

  it("still names a role that only announced itself and died", () => {
    const report = unstartedLanes(
      [
        candidate({
          notes: [
            note({
              author: { username: "kit-reviewer" },
              body: `👀 Reviewer picked this up.\n\n${START_NOTE_MARKER}`,
            }),
          ],
        }),
      ],
      NOW,
      12,
    );
    expect(report.findings).toHaveLength(1);
  });

  it("leaves a kit::spec at status::ready alone, because no agent owes it", () => {
    const spec = candidate({
      labels: [KIT.spec, STATUS.ready],
      clock: { label: STATUS.ready, at: "2026-11-10T07:00:00.000Z" },
    });
    const report = unstartedLanes([spec], NOW, 12);
    expect(report.findings).toEqual([]);
    expect(report.unjudged).toEqual([]);
    expect(roleFromLabels([...spec.labels])).toBeNull();
  });

  it("excludes a question and a blocked line", () => {
    const report = unstartedLanes(
      [
        candidate({ labels: [KIT.task, STATUS.approved, HUMAN.question] }),
        candidate({ labels: [KIT.task, STATUS.blocked] }),
      ],
      NOW,
      12,
    );
    expect(report.findings).toEqual([]);
    expect(report.unjudged).toEqual([]);
  });

  it("names a candidate at twelve hours and not one a minute younger", () => {
    const at = (iso: string) =>
      candidate({ clock: { label: STATUS.readyForReview, at: iso } });
    expect(
      unstartedLanes([at("2026-11-15T14:03:00.000Z")], NOW, 12).findings,
    ).toHaveLength(1);
    expect(
      unstartedLanes([at("2026-11-15T14:04:00.000Z")], NOW, 12).findings,
    ).toEqual([]);
  });

  it("keeps the approval question's own horizon out of this one", () => {
    // Twelve hours under a day-long horizon: the lane question names it, which
    // is exactly what a shared input would have suppressed.
    const report = unstartedLanes([candidate()], NOW, 12);
    expect(report.findings[0]?.ageHours).toBe(18);
  });

  it("reports an unrecorded or unreadable clock as unjudged, not as age zero", () => {
    const report = unstartedLanes(
      [candidate({ clock: null }), candidate({ iid: 230, notes: null })],
      NOW,
      12,
    );
    expect(report.findings).toEqual([]);
    expect(report.unjudged).toEqual([229, 230]);
  });

  it("lists the oldest first, then by iid", () => {
    const report = unstartedLanes(
      [
        candidate({ iid: 230, clock: { label: STATUS.readyForReview, at: "2026-11-14T02:00:00.000Z" } }),
        candidate({ iid: 231, clock: { label: STATUS.readyForReview, at: "2026-11-14T02:00:00.000Z" } }),
        candidate({ iid: 229, clock: { label: STATUS.readyForReview, at: "2026-11-15T02:00:00.000Z" } }),
      ],
      NOW,
      12,
    );
    expect(report.findings.map((f) => f.iid)).toEqual([230, 231, 229]);
  });
});

describe("the role rule is the relay's own", () => {
  /**
   * The matrix the relay dispatches on. A second copy of the label table in the
   * report would name a role nobody wakes, so every line here asks both.
   */
  const MATRIX: string[][] = [
    [KIT.spec, STATUS.draft],
    [KIT.spec, STATUS.ready],
    [KIT.spec, KIT.protector, STATUS.draft],
    [KIT.epic, STATUS.draft],
    [KIT.task, STATUS.draft],
    [KIT.task, STATUS.ready],
    [KIT.task, STATUS.inProgress],
    [KIT.task, STATUS.changesRequested],
    [KIT.task, STATUS.readyForReview],
    [KIT.task, STATUS.approved],
    [KIT.task, STATUS.testing],
    [KIT.task, STATUS.deployApproved],
    [KIT.docs, STATUS.readyForReview],
    [KIT.docs, STATUS.approved],
    [KIT.docs, KIT.preview, STATUS.approved],
    [KIT.docs, STATUS.changesRequested],
    [KIT.refactor, STATUS.ready],
    [KIT.refactor, STATUS.deployApproved],
    [KIT.protector, STATUS.deployApproved],
  ];

  it.each(MATRIX)("agrees with roleFromLabels for %j", (...labels) => {
    const clock = { label: STATUS.readyForReview, at: "2026-11-10T00:00:00.000Z" };
    const { findings } = unstartedLanes(
      [{ iid: 1, labels, clock, notes: [] }],
      NOW,
      12,
    );
    const expected = roleFromLabels(labels);
    expect(findings.map((f) => f.role)).toEqual(expected === null ? [] : [expected]);
  });
});

describe("reportUnstartedLanes", () => {
  it("writes one line per lane plus a total", () => {
    const lines: string[] = [];
    const written = reportUnstartedLanes(
      [
        {
          iid: 229,
          statusLabel: STATUS.readyForReview,
          clockAt: "2026-11-23T10:00:00Z",
          role: "reviewer",
          ageHours: 18,
        },
        {
          iid: 230,
          statusLabel: STATUS.approved,
          clockAt: "2026-11-23T16:00:00Z",
          role: "tester",
          ageHours: 12,
        },
      ],
      (line) => lines.push(line),
    );
    expect(lines).toEqual([
      "lane !229 status::ready-for-review reviewer 18h",
      "lane !230 status::approved tester 12h",
      "2 work merge request(s) with a status role that never ran",
    ]);
    expect(written).toBe(3);
  });

  it("still writes the clean line when there is nothing to name", () => {
    const lines: string[] = [];
    expect(reportUnstartedLanes([], (line) => lines.push(line))).toBe(1);
    expect(lines).toEqual([
      "0 work merge request(s) with a status role that never ran",
    ]);
  });
});
