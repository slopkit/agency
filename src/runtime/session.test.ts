import { afterEach, describe, expect, it } from "vitest";
import { ALL_AGENT_ROLES } from "../gitlab/labels.ts";
import {
  agencyDocumenterSweepSessionName,
  agencyDocumenterSweepSessionPrefix,
  agencyGuardianSessionName,
  agencyGuardianSessionPrefix,
  agencyIndexerMentionSessionName,
  agencyIndexerMentionSessionPrefix,
  agencyIndexerSessionName,
  agencyIndexerSessionPrefix,
  agencyJanitorSessionName,
  agencyJanitorSessionPrefix,
  agencyOperatorSessionName,
  agencyOperatorSessionPrefix,
  agencySessionName,
  agencySessionNameFor,
  agencySessionPrefix,
  agencySessionUrl,
  agencyStewardSessionDay,
  agencyStewardSessionName,
  agencyStewardSessionPrefix,
  mentionConversationKey,
  parseAgencySessionName,
  withSessionFooter,
} from "./session.ts";

describe("agencySessionName", () => {
  it("matches the Rig session name", () => {
    expect(agencySessionName("406", 1, "scaffolder")).toBe(
      "agency-406-1-scaffolder",
    );
  });

  it("uses a stable push slot when there is no MR", () => {
    expect(agencySessionName("42", 0, "documenter")).toBe(
      "agency-42-push-documenter",
    );
  });
});

describe("agencySessionPrefix", () => {
  it("is the prefix of an MR session name", () => {
    expect(agencySessionPrefix("406", 1)).toBe("agency-406-1-");
    expect(agencySessionName("406", 1, "scaffolder")).toMatch(
      new RegExp(`^${agencySessionPrefix("406", 1)}`),
    );
  });

  it("uses the push slot when the iid is not positive", () => {
    expect(agencySessionPrefix("42", 0)).toBe("agency-42-push-");
  });
});

describe("parseAgencySessionName", () => {
  it("takes an MR session apart", () => {
    expect(parseAgencySessionName("agency-8-55-reviewer")).toEqual({
      projectId: "8",
      mrIid: 55,
      role: "reviewer",
    });
  });

  it("marks the push slot as a push, not an iid", () => {
    expect(parseAgencySessionName("agency-8-push-documenter")).toEqual({
      projectId: "8",
      mrIid: "push",
      role: "documenter",
    });
  });

  it("does not claim the daily and conversation sessions", () => {
    for (const name of [
      "agency-steward-2026-10-27",
      "agency-janitor-102-2026-11-11",
      "agency-guardian-102-2026-11-11",
      "agency-operator-operator-6f1c2a",
      "something-else",
    ]) {
      expect(parseAgencySessionName(name)).toBeNull();
    }
  });
});

describe("agencyStewardSessionName", () => {
  it("names the steward day session", () => {
    expect(agencyStewardSessionName("2026-10-03")).toBe(
      "agency-steward-2026-10-03",
    );
    expect(agencyStewardSessionPrefix()).toBe("agency-steward-");
  });
});

describe("mentionConversationKey", () => {
  it("derives a URL-safe key from the mentioning MR", () => {
    expect(mentionConversationKey({ projectId: "102", mrIid: 47 })).toBe(
      "47-102",
    );
    // No `/` or `:` can reach a session name.
    expect(mentionConversationKey({ projectId: "102", mrIid: 47 })).toMatch(
      /^[A-Za-z0-9][A-Za-z0-9._-]*$/,
    );
  });

  it("refuses a project id a session name cannot carry", () => {
    expect(() => mentionConversationKey({ projectId: "a/b", mrIid: 47 }))
      .toThrow(/id must be non-empty and match/);
  });
});

describe("agencyStewardSessionDay", () => {
  it("takes KIT_STEWARD_DATE over the clock, and names the same day", () => {
    expect(agencyStewardSessionDay({
      env: { KIT_STEWARD_DATE: "2026-10-03" },
      now: new Date("2026-10-09T12:00:00.000Z"),
    })).toEqual({
      date: "2026-10-03",
      name: "agency-steward-2026-10-03",
    });
  });

  it("resolves the UTC day from the given instant, either side of midnight", () => {
    // A fixed instant, so the near-midnight case cannot race the wall clock.
    expect(agencyStewardSessionDay({
      env: {},
      now: new Date("2026-10-03T23:59:59.999Z"),
    })).toEqual({
      date: "2026-10-03",
      name: "agency-steward-2026-10-03",
    });
    expect(agencyStewardSessionDay({
      env: {},
      now: new Date("2026-10-04T00:00:00.001Z"),
    })).toEqual({
      date: "2026-10-04",
      name: "agency-steward-2026-10-04",
    });
  });
});

describe("agencySessionNameFor", () => {
  it("names sessions agency-{project}-{mr}-{role}", () => {
    expect(agencySessionNameFor({ projectId: "42", mrIid: 3, role: "developer" }))
      .toBe("agency-42-3-developer");
  });

  it("round-trips every MR role through the parser", () => {
    // The role list is the dispatcher's, not a copy of it: a ninth agent role
    // joins this proof when it joins ALL_AGENT_ROLES.
    for (const role of ALL_AGENT_ROLES) {
      const name = agencySessionNameFor({
        projectId: "102",
        mrIid: 259,
        role,
      });
      expect(parseAgencySessionName(name)).toEqual({
        projectId: "102",
        mrIid: 259,
        role,
      });
    }
  });

  it("round-trips the push form to the push slot", () => {
    const name = agencySessionNameFor({
      projectId: "102",
      mrIid: 0,
      role: "documenter",
    });
    expect(name).toBe("agency-102-push-documenter");
    expect(parseAgencySessionName(name)).toEqual({
      projectId: "102",
      mrIid: "push",
      role: "documenter",
    });
  });

  it("keys the operator and indexer mentions by the mentioning MR", () => {
    // Byte-identical to what the relay produced before the derivation moved,
    // and outside the MR grammar the console groups by.
    const operator = agencySessionNameFor({
      projectId: "102",
      mrIid: 47,
      role: "operator",
    });
    const indexer = agencySessionNameFor({
      projectId: "102",
      mrIid: 47,
      role: "indexer",
    });
    expect(operator).toBe("agency-operator-47-102");
    expect(indexer).toBe("agency-indexer-47-102");
    expect(parseAgencySessionName(operator)).toBeNull();
    expect(parseAgencySessionName(indexer)).toBeNull();
  });

  it("names the steward by its UTC day, outside the MR grammar", () => {
    const name = agencySessionNameFor(
      { projectId: "102", mrIid: 47, role: "steward" },
      { env: { KIT_STEWARD_DATE: "2026-10-03" } },
    );
    expect(name).toBe("agency-steward-2026-10-03");
    expect(parseAgencySessionName(name)).toBeNull();
  });
});

describe("agencySessionUrl", () => {
  afterEach(() => {
    delete process.env.RIG_RUNTIME_URL;
  });

  it("points at /sessions/<name> on the runtime host", () => {
    expect(agencySessionUrl({
      projectId: "406",
      mrIid: 1,
      role: "scaffolder",
      runtimeUrl: "https://rig-runtime.slopkit.dev/",
    })).toBe(
      "https://rig-runtime.slopkit.dev/sessions/agency-406-1-scaffolder",
    );
  });

  it("uses RIG_RUNTIME_URL when set", () => {
    process.env.RIG_RUNTIME_URL = "https://rig.example";
    expect(agencySessionUrl({
      projectId: "1",
      mrIid: 2,
      role: "developer",
    })).toBe("https://rig.example/sessions/agency-1-2-developer");
  });
});

describe("agencyGuardianSessionName", () => {
  it("names the guardian day session per project", () => {
    expect(agencyGuardianSessionName("42", "2026-10-04")).toBe(
      "agency-guardian-42-2026-10-04",
    );
    expect(agencyGuardianSessionPrefix("42")).toBe("agency-guardian-42-");
  });
});

describe("agencyJanitorSessionName", () => {
  it("names the janitor survey session per project and day", () => {
    expect(agencyJanitorSessionName("42", "2026-11-09")).toBe(
      "agency-janitor-42-2026-11-09",
    );
    expect(agencyJanitorSessionPrefix("42")).toBe("agency-janitor-42-");
  });
});

describe("agencyDocumenterSweepSessionName", () => {
  it("names the documenter sweep session per project and day", () => {
    expect(agencyDocumenterSweepSessionName("42", "2026-11-15")).toBe(
      "agency-documenter-42-2026-11-15",
    );
    expect(agencyDocumenterSweepSessionPrefix("42")).toBe(
      "agency-documenter-42-",
    );
  });
});

describe("agencyIndexerSessionName", () => {
  it("names the indexer day session per project", () => {
    expect(agencyIndexerSessionName("42", "2026-11-20")).toBe(
      "agency-indexer-42-2026-11-20",
    );
    expect(agencyIndexerSessionPrefix("42")).toBe("agency-indexer-42-");
  });

  it("names the mention conversation without a project or date", () => {
    expect(agencyIndexerMentionSessionName("47-102")).toBe(
      "agency-indexer-47-102",
    );
    expect(agencyIndexerMentionSessionPrefix()).toBe("agency-indexer-");
  });
});

describe("agencyOperatorSessionName", () => {
  it("names the operator conversation session", () => {
    expect(agencyOperatorSessionName("abc")).toBe("agency-operator-abc");
    expect(agencyOperatorSessionPrefix()).toBe("agency-operator-");
  });
});

describe("withSessionFooter", () => {
  const url =
    "https://rig-runtime.slopkit.dev/sessions/agency-1-2-developer";

  it("keeps the body intact and adds a ruled-off session link", () => {
    const out = withSessionFooter("Spec refined.", url);
    expect(out.startsWith("Spec refined.")).toBe(true);
    expect(out).toContain("\n\n---\n\n");
    expect(out).toContain(`[Runtime session](${url})`);
    expect(out.indexOf("---")).toBeGreaterThan(out.indexOf("Spec refined."));
  });

  it("does not append twice", () => {
    const once = withSessionFooter("Hi", url);
    const twice = withSessionFooter(once, url);
    expect(twice).toBe(once);
    expect(twice.split("[Runtime session]").length).toBe(2);
  });
});
