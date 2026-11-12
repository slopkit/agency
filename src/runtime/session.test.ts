import { afterEach, describe, expect, it } from "vitest";
import {
  agencyGuardianSessionName,
  agencyGuardianSessionPrefix,
  agencyJanitorSessionName,
  agencyJanitorSessionPrefix,
  agencyOperatorSessionName,
  agencyOperatorSessionPrefix,
  agencySessionName,
  agencySessionPrefix,
  agencySessionUrl,
  agencyStewardSessionName,
  agencyStewardSessionPrefix,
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
