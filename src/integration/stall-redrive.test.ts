import { describe, expect, it } from "vitest";
import {
  attemptsMarker,
  formatAttempts,
  nextAttempts,
  planRedrive,
  readAttempts,
  redriveCounts,
  redriveEndpoint,
  redriveSummaryLine,
  reportRedrivePlan,
  requestRedrive,
  type RedriveAttempt,
  type RedriveFinding,
  type RedriveResult,
} from "./stall-redrive.ts";
import type { UnstartedLane } from "./unstarted-lanes.ts";

/**
 * `!244`'s shape: ready for the developer for seventy-one hours with the branch
 * finished, and no event left to wake the role that never moved it.
 */
function lane(overrides: Partial<UnstartedLane> = {}): UnstartedLane {
  return {
    iid: 244,
    statusLabel: "status::ready",
    clockAt: "2026-11-21T02:13:32.000Z",
    role: "developer",
    ageHours: 71,
    ...overrides,
  };
}

function attempt(overrides: Partial<RedriveAttempt> = {}): RedriveAttempt {
  return {
    iid: 244,
    role: "developer",
    statusLabel: "status::ready",
    clockAt: "2026-11-21T02:13:32.000Z",
    night: "2026-11-23",
    outcome: "sent",
    ...overrides,
  };
}

const TONIGHT = "2026-11-24";

function lines(plan: ReturnType<typeof planRedrive>): string[] {
  const out: string[] = [];
  reportRedrivePlan(plan, (line) => out.push(line));
  return out;
}

describe("planRedrive", () => {
  it("drives a finding whose key has no attempt", () => {
    const plan = planRedrive({
      findings: [lane()],
      attempts: [],
      tonight: TONIGHT,
    });
    expect(plan.sends).toEqual([
      {
        iid: 244,
        role: "developer",
        statusLabel: "status::ready",
        clockAt: "2026-11-21T02:13:32.000Z",
      },
    ]);
    expect(plan.escalations).toEqual([]);
    expect(lines(plan)).toEqual([]);
  });

  it("escalates a finding whose key was already driven on an earlier night", () => {
    const plan = planRedrive({
      findings: [lane()],
      attempts: [attempt()],
      tonight: TONIGHT,
    });
    expect(plan.sends).toEqual([]);
    expect(plan.escalations).toEqual([
      {
        iid: 244,
        role: "developer",
        statusLabel: "status::ready",
        clockAt: "2026-11-21T02:13:32.000Z",
        attemptedOn: "2026-11-23",
      },
    ]);
    expect(lines(plan)).toEqual([
      "redrive !244 status::ready developer escalated: attempted 2026-11-23, needs a person",
    ]);
  });

  it("keeps escalating a key an earlier night already named a person for", () => {
    const plan = planRedrive({
      findings: [lane()],
      attempts: [attempt({ night: "2026-11-22", outcome: "escalated" })],
      tonight: TONIGHT,
    });
    expect(plan.sends).toEqual([]);
    expect(plan.escalations).toHaveLength(1);
  });

  it("does nothing for a key tonight already handled, whatever that handling was", () => {
    const expected: Record<string, string> = {
      sent: "redrive !244 status::ready developer already attempted tonight",
      escalated: "redrive !244 status::ready developer already attempted tonight",
      skipped: "redrive !244 status::ready developer already handled tonight (skipped)",
      refused: "redrive !244 status::ready developer already handled tonight (refused)",
    };
    for (const [outcome, line] of Object.entries(expected)) {
      const plan = planRedrive({
        findings: [lane()],
        attempts: [
          attempt({ night: TONIGHT, outcome: outcome as RedriveAttempt["outcome"] }),
        ],
        tonight: TONIGHT,
      });
      expect(plan.sends).toEqual([]);
      expect(plan.escalations).toEqual([]);
      expect(plan.already).toHaveLength(1);
      expect(lines(plan)).toEqual([line]);
    }
  });

  it("tries again after a skip or a refusal from an earlier night", () => {
    for (const outcome of ["skipped", "refused"] as const) {
      const plan = planRedrive({
        findings: [lane()],
        attempts: [attempt({ outcome })],
        tonight: TONIGHT,
      });
      expect(plan.sends).toHaveLength(1);
      expect(plan.escalations).toEqual([]);
    }
  });

  it("drives a new key when a re-driven role moved the clock", () => {
    // The earlier night drove `status::ready` at the old clock; the role then
    // wrote and handed the MR on, so the label was re-added and the key is new.
    const moved = lane({ clockAt: "2026-11-24T04:00:00.000Z" });
    const plan = planRedrive({
      findings: [moved],
      attempts: [attempt()],
      tonight: TONIGHT,
    });
    expect(plan.sends).toEqual([
      {
        iid: 244,
        role: "developer",
        statusLabel: "status::ready",
        clockAt: "2026-11-24T04:00:00.000Z",
      },
    ]);
    expect(plan.escalations).toEqual([]);
  });

  it("drives up to the cap and defers the rest, in the findings' order", () => {
    const findings = [1, 2, 3, 4].map((iid) =>
      lane({ iid, ageHours: 100 - iid })
    );
    const plan = planRedrive({ findings, attempts: [], tonight: TONIGHT, cap: 3 });
    expect(plan.sends.map((key) => key.iid)).toEqual([1, 2, 3]);
    expect(plan.deferred.map((key) => key.iid)).toEqual([4]);
    expect(lines(plan)).toEqual([
      "redrive !4 status::ready developer deferred: cap of 3 reached",
    ]);
  });

  it("does not spend the cap on findings that are escalated or already handled", () => {
    const findings = [lane({ iid: 1 }), lane({ iid: 2 }), lane({ iid: 3 })];
    const plan = planRedrive({
      findings,
      attempts: [
        attempt({ iid: 1 }),
        attempt({ iid: 2, night: TONIGHT, outcome: "skipped" }),
      ],
      tonight: TONIGHT,
      cap: 1,
    });
    expect(plan.sends.map((key) => key.iid)).toEqual([3]);
    expect(plan.deferred).toEqual([]);
  });

  it("counts a night's work", () => {
    const findings = [lane({ iid: 1 }), lane({ iid: 2 }), lane({ iid: 3 })];
    const plan = planRedrive({
      findings,
      attempts: [attempt({ iid: 3 })],
      tonight: TONIGHT,
      cap: 1,
    });
    const results: RedriveResult[] = [
      { ...plan.sends[0]!, outcome: "sent" },
    ];
    expect(redriveCounts(plan, results)).toEqual({
      driven: 1,
      skipped: 0,
      escalated: 1,
      deferred: 1,
      refused: 0,
      already: 0,
    });
    expect(redriveSummaryLine(redriveCounts(plan, results))).toBe(
      "redrive: driven=1 skipped=0 escalated=1 deferred=1 refused=0 already=0",
    );
  });

  it("counts refused drivers separately from sent ones", () => {
    const plan = planRedrive({
      findings: [lane({ iid: 1 }), lane({ iid: 2 })],
      attempts: [],
      tonight: TONIGHT,
    });
    const results: RedriveResult[] = [
      { ...plan.sends[0]!, outcome: "refused", reason: "relay unreachable" },
      { ...plan.sends[1]!, outcome: "skipped", reason: "session running" },
    ];
    expect(redriveCounts(plan, results)).toMatchObject({
      driven: 0,
      skipped: 1,
      refused: 1,
    });
  });
});

describe("planRedrive — two questions, one night", () => {
  /** An approved stall's key: the same shape the lane question produces. */
  function stall(overrides: Partial<RedriveFinding> = {}): RedriveFinding {
    return {
      iid: 246,
      statusLabel: "status::approved",
      clockAt: "2026-11-22T02:13:32.000Z",
      role: "documenter",
      ageHours: 176,
      ...overrides,
    };
  }

  it("sends one wake for a waiting period both questions found", () => {
    // An approval whose role never wrote since the clock is a lane finding and a
    // stall: same MR, role, label and clock. One wake, one ledger line.
    const findings = [stall(), stall()];
    const plan = planRedrive({ findings, attempts: [], tonight: TONIGHT });
    expect(plan.sends).toHaveLength(1);
    expect(plan.deferred).toEqual([]);
    const attempts = nextAttempts({
      previous: [],
      findings,
      plan,
      results: [{ ...plan.sends[0]!, outcome: "sent" }],
      tonight: TONIGHT,
    });
    expect(attempts).toHaveLength(1);
    expect(attempts[0]?.iid).toBe(246);
  });

  it("spends the cap on the oldest waiting periods, whichever question found them", () => {
    // Three young lanes listed first must not defer a week-old approval.
    const findings = [
      lane({ iid: 301, ageHours: 13 }),
      lane({ iid: 302, ageHours: 13 }),
      lane({ iid: 303, ageHours: 13 }),
      stall(),
    ];
    const plan = planRedrive({ findings, attempts: [], tonight: TONIGHT, cap: 3 });
    expect(plan.sends.map((key) => key.iid)).toEqual([246, 301, 302]);
    expect(plan.deferred.map((key) => key.iid)).toEqual([303]);
    expect(lines(plan)).toEqual([
      "redrive !303 status::ready developer deferred: cap of 3 reached",
    ]);
  });

  it("keeps an accepted stall attempt in the ledger, so tomorrow escalates it", () => {
    // The ledger is built from every finding the night considered, not from the
    // lane list alone: pruning the stall would drive `!246` every night.
    const stalls = [stall()];
    const plan = planRedrive({ findings: stalls, attempts: [], tonight: TONIGHT });
    const attempts = nextAttempts({
      previous: [],
      findings: stalls,
      plan,
      results: [{ ...plan.sends[0]!, outcome: "sent" }],
      tonight: TONIGHT,
    });
    expect(attempts).toHaveLength(1);

    const tomorrow = planRedrive({
      findings: stalls,
      attempts,
      tonight: "2026-11-25",
    });
    expect(tomorrow.sends).toEqual([]);
    expect(tomorrow.escalations).toEqual([
      {
        iid: 246,
        role: "documenter",
        statusLabel: "status::approved",
        clockAt: "2026-11-22T02:13:32.000Z",
        attemptedOn: TONIGHT,
      },
    ]);
    expect(lines(tomorrow)).toEqual([
      "redrive !246 status::approved documenter escalated: attempted 2026-11-24, needs a person",
    ]);
  });
});

describe("nextAttempts", () => {
  it("records the night and the outcome of each driven key", () => {
    const findings = [lane()];
    const plan = planRedrive({ findings, attempts: [], tonight: TONIGHT });
    const attempts = nextAttempts({
      previous: [],
      findings,
      plan,
      results: [{ ...plan.sends[0]!, outcome: "sent" }],
      tonight: TONIGHT,
    });
    expect(attempts).toEqual([attempt({ night: TONIGHT, outcome: "sent" })]);
    expect(attempts[0]?.reason).toBeUndefined();
  });

  it("drops the keys tonight's findings no longer hold and keeps the rest", () => {
    const findings = [lane({ iid: 244 })];
    const attempts = nextAttempts({
      previous: [
        attempt({ iid: 239, role: "documenter", statusLabel: "status::approved" }),
        attempt({ iid: 244 }),
      ],
      findings,
      plan: planRedrive({ findings, attempts: [attempt()], tonight: TONIGHT }),
      results: [],
      tonight: TONIGHT,
    });
    expect(attempts.map((a) => a.iid)).toEqual([244]);
    // The survivor is the escalation tonight's plan made of it, written once.
    expect(attempts[0]).toEqual(attempt({ night: TONIGHT, outcome: "escalated" }));
  });

  it("turns an earlier night's drive into tonight's escalation", () => {
    const findings = [lane()];
    const plan = planRedrive({
      findings,
      attempts: [attempt()],
      tonight: TONIGHT,
    });
    const attempts = nextAttempts({
      previous: [attempt()],
      findings,
      plan,
      results: [],
      tonight: TONIGHT,
    });
    expect(attempts).toEqual([
      attempt({ night: TONIGHT, outcome: "escalated" }),
    ]);
  });

  it("leaves an escalation written on an earlier night exactly as it was", () => {
    const findings = [lane()];
    const previous = [attempt({ night: "2026-11-22", outcome: "escalated" })];
    const plan = planRedrive({ findings, attempts: previous, tonight: TONIGHT });
    const attempts = nextAttempts({
      previous,
      findings,
      plan,
      results: [],
      tonight: TONIGHT,
    });
    expect(attempts).toEqual(previous);
    // Which is what keeps a second escalating night to a description rewrite
    // rather than a nightly change: the marker this produces is unchanged.
    expect(attemptsMarker(attempts)).toBe(attemptsMarker(previous));
  });

  it("records a refusal's reason and no attempt for a deferred key", () => {
    const findings = [lane({ iid: 1 }), lane({ iid: 2 })];
    const plan = planRedrive({
      findings,
      attempts: [],
      tonight: TONIGHT,
      cap: 1,
    });
    const attempts = nextAttempts({
      previous: [],
      findings,
      plan,
      results: [
        { ...plan.sends[0]!, outcome: "refused", reason: "relay unreachable" },
      ],
      tonight: TONIGHT,
    });
    expect(attempts).toEqual([
      attempt({ iid: 1, night: TONIGHT, outcome: "refused", reason: "relay unreachable" }),
    ]);
    // The deferred finding is untried, so the next night drives it.
    const next = planRedrive({ findings, attempts, tonight: "2026-11-25" });
    expect(next.sends.map((key) => key.iid)).toEqual([1, 2]);
  });
});

describe("the ledger marker", () => {
  it("round-trips entries and their reasons", () => {
    const attempts = [
      attempt({
        iid: 239,
        role: "documenter",
        statusLabel: "status::approved",
        night: TONIGHT,
        outcome: "escalated",
      }),
      attempt({ night: TONIGHT, outcome: "skipped", reason: "session running" }),
    ];
    expect(readAttempts(attemptsMarker(attempts))).toEqual(attempts);
  });

  it("reads a description written before this shipped as no attempts", () => {
    expect(readAttempts("<!-- lanes: -->\n<!-- scanned:1 at:2026-10-29T02:03:39Z -->"))
      .toEqual([]);
    expect(readAttempts(null)).toEqual([]);
  });

  it("keeps the marker on one line whatever a refusal reason says", () => {
    const marker = attemptsMarker([
      attempt({
        night: TONIGHT,
        outcome: "refused",
        reason: "bad\nthing, with ; punctuation > and an end -->",
      }),
    ]);
    expect(marker).not.toContain("\n");
    expect(marker.endsWith(" -->")).toBe(true);
    expect(marker.match(/-->/g)).toHaveLength(1);
    expect(readAttempts(marker)[0]?.outcome).toBe("refused");
    expect(readAttempts(marker)[0]?.reason).toContain("bad thing");
  });

  it("drops an entry it cannot read instead of letting it suppress a wake", () => {
    const body = "<!-- attempts:not-an-entry ; 244,developer,status::ready," +
      "2026-11-21T02:13:32.000Z,2026-11-24,sent, -->";
    expect(readAttempts(body)).toEqual([
      attempt({ night: "2026-11-24", outcome: "sent" }),
    ]);
  });

  it("writes an empty marker for an empty ledger", () => {
    expect(attemptsMarker([])).toBe("<!-- attempts: -->");
    expect(formatAttempts([])).toBe("");
    expect(readAttempts(attemptsMarker([]))).toEqual([]);
  });

  it("orders entries deterministically, so two equal ledgers write the same marker", () => {
    const a = attempt({ iid: 244 });
    const b = attempt({
      iid: 239,
      role: "documenter",
      statusLabel: "status::approved",
    });
    expect(attemptsMarker([a, b])).toBe(attemptsMarker([b, a]));
  });
});

describe("redriveEndpoint", () => {
  it("derives the relay base from the hook URL the group carries", () => {
    expect(redriveEndpoint("https://relay.slopkit.dev/hooks/gitlab"))
      .toBe("https://relay.slopkit.dev/api/redrive");
  });

  it("accepts a child project's override", () => {
    expect(redriveEndpoint("https://other.example:8443/kit/hooks/gitlab"))
      .toBe("https://other.example:8443/kit/api/redrive");
  });

  it("refuses to guess when the value is unset, empty or not a hook URL", () => {
    expect(redriveEndpoint(undefined)).toBeNull();
    expect(redriveEndpoint("")).toBeNull();
    expect(redriveEndpoint("https://relay.slopkit.dev")).toBeNull();
    expect(redriveEndpoint("/hooks/gitlab")).toBeNull();
    expect(redriveEndpoint("relay.slopkit.dev/hooks/gitlab")).toBeNull();
  });
});

describe("requestRedrive", () => {
  const key = {
    iid: 244,
    role: "developer",
    statusLabel: "status::ready",
    clockAt: "2026-11-21T02:13:32.000Z",
  };

  function stub(answer: Response | Error) {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), ...(init ? { init } : {}) });
      if (answer instanceof Error) throw answer;
      return answer;
    }) as typeof fetch;
    return { fetchImpl, calls };
  }

  it("sends project, merge request and role only", async () => {
    const { fetchImpl, calls } = stub(
      new Response(JSON.stringify({ outcome: "sent", session: "s" }), {
        status: 200,
      }),
    );
    const answer = await requestRedrive({
      endpoint: "https://relay.example/api/redrive",
      token: "hook-token",
      projectId: "102",
      key,
      fetchImpl,
    });
    expect(answer).toEqual({ outcome: "sent" });
    expect(calls[0]?.url).toBe("https://relay.example/api/redrive");
    expect(calls[0]?.init?.headers).toMatchObject({
      "x-gitlab-token": "hook-token",
    });
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      projectId: "102",
      mrIid: 244,
      role: "developer",
    });
  });

  it("reads the relay's skip reason", async () => {
    const { fetchImpl } = stub(
      new Response(
        JSON.stringify({
          outcome: "skipped",
          reason: "session running",
          session: "agency-102-244-developer",
        }),
        { status: 200 },
      ),
    );
    const answer = await requestRedrive({
      endpoint: "https://relay.example/api/redrive",
      token: "t",
      projectId: "102",
      key,
      fetchImpl,
    });
    expect(answer).toEqual({ outcome: "skipped", reason: "session running" });
  });

  it("reads a refusal's reason", async () => {
    const { fetchImpl } = stub(
      new Response(JSON.stringify({ outcome: "refused", reason: "a person holds this merge request" }), {
        status: 409,
      }),
    );
    const answer = await requestRedrive({
      endpoint: "https://relay.example/api/redrive",
      token: "t",
      projectId: "102",
      key,
      fetchImpl,
    });
    expect(answer).toEqual({
      outcome: "refused",
      reason: "a person holds this merge request",
    });
  });

  it("treats an unanswered request as a refusal, not a hang", async () => {
    const { fetchImpl } = stub(new DOMException("timed out", "TimeoutError"));
    const answer = await requestRedrive({
      endpoint: "https://relay.example/api/redrive",
      token: "t",
      projectId: "102",
      key,
      fetchImpl,
    });
    expect(answer.outcome).toBe("refused");
    expect(answer).toMatchObject({ reason: expect.stringContaining("unreachable") });
  });

  it("falls back to the status when a refusal carries no JSON", async () => {
    const { fetchImpl } = stub(new Response("nope", { status: 502 }));
    const answer = await requestRedrive({
      endpoint: "https://relay.example/api/redrive",
      token: "t",
      projectId: "102",
      key,
      fetchImpl,
    });
    expect(answer).toEqual({ outcome: "refused", reason: "HTTP 502" });
  });
});
