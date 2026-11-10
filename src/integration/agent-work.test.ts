import { describe, expect, it } from "vitest";
import { didWork, probeSessionTurns, type SessionTurnProbe } from "./agent-work.ts";

describe("didWork", () => {
  it("counts a kit-role note as work", () => {
    expect(didWork({ note: true, commit: false, session: "none" })).toBe(true);
  });

  it("counts a kit-role commit as work", () => {
    expect(didWork({ note: false, commit: true, session: "absent" })).toBe(true);
  });

  it("does not count a session with no turns", () => {
    expect(didWork({ note: false, commit: false, session: "empty" })).toBe(false);
  });

  it("does not count a session that does not exist", () => {
    expect(didWork({ note: false, commit: false, session: "absent" })).toBe(false);
  });

  it("counts a session that ran a turn", () => {
    expect(didWork({ note: false, commit: false, session: "turns" })).toBe(true);
  });

  it("treats an unconfigured runtime as worked, as before", () => {
    expect(didWork({ note: false, commit: false, session: "none" })).toBe(true);
  });
});

function probe(overrides: Partial<SessionTurnProbe> = {}): SessionTurnProbe {
  return {
    runtimeUrl: "https://runtime.example",
    runtimeToken: "token",
    databaseUrl: "postgres://flue@db/flue",
    ...overrides,
  };
}

const OPTS = { name: "agency-102-78-developer", agent: "developer", role: "developer", mrId: 9001 };

describe("probeSessionTurns", () => {
  it("reads the conversation stream for at least one turn", async () => {
    const paths: string[] = [];
    const result = await probeSessionTurns(
      probe({
        sessionExists: async () => true,
        query: async (_sql, params) => {
          paths.push(String(params[0]));
          return { rows: [{ entries: "3" }] };
        },
      }),
      OPTS,
    );
    expect(result).toEqual({ session: "turns", noEvidence: false });
    expect(paths).toEqual(["agents/developer/kit-mr-9001-developer"]);
  });

  it("reports a session with zero turns as empty", async () => {
    const result = await probeSessionTurns(
      probe({
        sessionExists: async () => true,
        query: async () => ({ rows: [{ entries: "0" }] }),
      }),
      OPTS,
    );
    expect(result).toEqual({ session: "empty", noEvidence: false });
  });

  it("reports an unknown session name as absent without asking the database", async () => {
    let queried = false;
    const result = await probeSessionTurns(
      probe({
        sessionExists: async () => false,
        query: async () => {
          queried = true;
          return { rows: [] };
        },
      }),
      OPTS,
    );
    expect(result).toEqual({ session: "absent", noEvidence: false });
    expect(queried).toBe(false);
  });

  it("stands down when no runtime is configured", async () => {
    const lines: string[] = [];
    const result = await probeSessionTurns(
      probe({ runtimeUrl: "", log: (line) => lines.push(line) }),
      OPTS,
    );
    expect(result).toEqual({ session: "none", noEvidence: true });
    expect(lines).toHaveLength(1);
  });

  it("stands down with a warning when the stream cannot be read", async () => {
    const lines: string[] = [];
    const result = await probeSessionTurns(
      probe({
        sessionExists: async () => true,
        query: async () => {
          throw new Error("connect ECONNREFUSED");
        },
        log: (line) => lines.push(line),
      }),
      OPTS,
    );
    expect(result).toEqual({ session: "turns", noEvidence: true });
    expect(lines.join(" ")).toMatch(/no evidence source for .* treating as worked/);
  });

  it("stands down with a warning when a session exists and no DSN is set", async () => {
    const lines: string[] = [];
    const result = await probeSessionTurns(
      probe({
        databaseUrl: "",
        sessionExists: async () => true,
        log: (line) => lines.push(line),
      }),
      OPTS,
    );
    expect(result).toEqual({ session: "turns", noEvidence: true });
    expect(lines.join(" ")).toContain("no evidence source for");
  });

  it("stands down when the runtime lookup throws", async () => {
    const result = await probeSessionTurns(
      probe({
        sessionExists: async () => {
          throw new Error("503");
        },
      }),
      OPTS,
    );
    expect(result).toEqual({ session: "none", noEvidence: true });
  });
});
