import { describe, expect, it } from "vitest";
import {
  AGENT_IDENTITIES,
  identityForRole,
  isAgentUsername,
  isMachineUsername,
  legacyAgentUsername,
  roleFromLabels,
} from "./identities.ts";
import { KIT, STATUS } from "../gitlab/labels.ts";

describe("AGENT_IDENTITIES", () => {
  it("includes the cast including debugger", () => {
    expect(AGENT_IDENTITIES.map((i) => i.role)).toEqual([
      "scaffolder",
      "planner",
      "developer",
      "reviewer",
      "tester",
      "documenter",
      "guardian",
      "janitor",
      "steward",
      "indexer",
      "operator",
      "debugger",
    ]);
    expect(identityForRole("scaffolder")?.name).toBe("Richard (scaffolder)");
    expect(identityForRole("scaffolder")?.username).toBe("bot-scaffolder");
    expect(identityForRole("scaffolder")?.tokenVar).toBe("KIT_TOKEN_SCAFFOLDER");
    expect(identityForRole("scaffolder")?.email).toBe(
      "bot-scaffolder@slopkit.dev",
    );
    expect(identityForRole("scaffolder")?.avatar).toBe(
      "https://agency.slopkit.dev/avatars/richard.png",
    );
    expect(identityForRole("documenter")?.name).toBe("Barbara (documenter)");
    expect(identityForRole("documenter")?.username).toBe("bot-documenter");
    expect(identityForRole("documenter")?.tokenVar).toBe(
      "KIT_TOKEN_DOCUMENTER",
    );
    expect(identityForRole("documenter")?.avatar).toBe(
      "https://agency.slopkit.dev/avatars/barbara.png",
    );
    expect(identityForRole("operator")?.name).toBe("Mycroft (operator)");
    expect(identityForRole("operator")?.username).toBe("bot-operator");
    expect(identityForRole("operator")?.tokenVar).toBe("KIT_TOKEN_OPERATOR");
    expect(identityForRole("operator")?.avatar).toBe(
      "https://agency.slopkit.dev/avatars/mycroft.png",
    );
    expect(identityForRole("operator")?.avatarPath.endsWith("/mycroft.png"))
      .toBe(true);
    expect(identityForRole("janitor")?.name).toBe("Winston (janitor)");
    expect(identityForRole("janitor")?.username).toBe("bot-janitor");
    expect(identityForRole("janitor")?.tokenVar).toBe("KIT_TOKEN_JANITOR");
    expect(identityForRole("janitor")?.avatar).toBe(
      "https://agency.slopkit.dev/avatars/winston.png",
    );
    expect(identityForRole("janitor")?.avatarPath.endsWith("/winston.png"))
      .toBe(true);
  });

  it("gives every agent an address on the agents' own domain", () => {
    for (const identity of AGENT_IDENTITIES) {
      expect(identity.email).toBe(`${identity.username}@slopkit.dev`);
    }
  });
});

describe("isAgentUsername", () => {
  it("matches bot-* identities", () => {
    expect(isAgentUsername("bot-scaffolder")).toBe(true);
    expect(isAgentUsername("group_158_bot_x")).toBe(false);
    expect(isAgentUsername("wsosnowski")).toBe(false);
  });
});

describe("isMachineUsername", () => {
  it("counts the relay's own service account as machinery", () => {
    expect(isMachineUsername("kit-relay")).toBe(true);
    expect(isMachineUsername("bot-developer")).toBe(true);
    expect(isMachineUsername("wsosnowski")).toBe(false);
  });
});

describe("legacyAgentUsername", () => {
  it("names the account the bootstrap renames in place", () => {
    expect(legacyAgentUsername("scaffolder")).toBe("kit-scaffolder");
  });
});

describe("roleFromLabels", () => {
  it("maps kit::spec + status::draft to scaffolder; ready waits for merge", () => {
    expect(roleFromLabels([KIT.spec, STATUS.draft])).toBe("scaffolder");
    expect(roleFromLabels([KIT.spec, STATUS.ready])).toBeNull();
    expect(roleFromLabels([KIT.spec])).toBeNull();
  });

  it("maps draft task to planner and ready task to developer", () => {
    expect(roleFromLabels([KIT.task, STATUS.draft])).toBe("planner");
    expect(roleFromLabels([KIT.task, STATUS.ready])).toBe("developer");
  });

  it("prefers reviewer/tester statuses", () => {
    expect(roleFromLabels([KIT.task, STATUS.readyForReview])).toBe("reviewer");
    expect(roleFromLabels([KIT.task, STATUS.testing])).toBe("tester");
    expect(roleFromLabels([KIT.task, STATUS.approved])).toBe("tester");
  });

  it("maps deploy-approved to developer so they can merge or fix CI", () => {
    expect(roleFromLabels([KIT.task, STATUS.deployApproved])).toBe(
      "developer",
    );
  });

  it("routes the kit::refactor lane to the janitor", () => {
    expect(roleFromLabels([KIT.refactor, STATUS.ready])).toBe("janitor");
    expect(roleFromLabels([KIT.refactor, STATUS.inProgress])).toBe("janitor");
    expect(roleFromLabels([KIT.refactor, STATUS.changesRequested])).toBe(
      "janitor",
    );
    expect(roleFromLabels([KIT.refactor, STATUS.deployApproved])).toBe(
      "janitor",
    );
    // Review and test still belong to the reviewer and tester.
    expect(roleFromLabels([KIT.refactor, STATUS.readyForReview])).toBe(
      "reviewer",
    );
    expect(roleFromLabels([KIT.refactor, STATUS.approved])).toBe("tester");
    expect(roleFromLabels([KIT.refactor, STATUS.testing])).toBe("tester");
  });

  it("maps kit::docs review and merge to documenter except preview tester", () => {
    expect(roleFromLabels([KIT.docs, STATUS.readyForReview])).toBe("reviewer");
    expect(roleFromLabels([KIT.docs, STATUS.changesRequested])).toBe(
      "documenter",
    );
    expect(roleFromLabels([KIT.docs, STATUS.approved])).toBe("documenter");
    expect(roleFromLabels([KIT.docs, KIT.preview, STATUS.approved])).toBe(
      "tester",
    );
    expect(roleFromLabels([KIT.docs, STATUS.deployApproved])).toBe(
      "documenter",
    );
  });

  it("ignores next:: and derives only from kit/status", () => {
    expect(
      roleFromLabels([KIT.spec, STATUS.draft, "next::developer"]),
    ).toBe("scaffolder");
    expect(roleFromLabels(["next::reviewer"])).toBeNull();
  });
});

describe("roleFromLabels with guardian", () => {
  it("routes deploy-approved protector MRs to guardian", () => {
    expect(roleFromLabels([STATUS.deployApproved, KIT.protector])).toBe(
      "guardian",
    );
  });
  it("keeps non-protector deploy-approved on developer", () => {
    expect(roleFromLabels([STATUS.deployApproved])).toBe("developer");
  });
  it("does not dispatch scaffolder refine for guardian specs", () => {
    expect(roleFromLabels([KIT.spec, KIT.protector, STATUS.draft])).toBeNull();
  });
});
