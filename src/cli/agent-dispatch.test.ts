import { describe, expect, it } from "vitest";
import { roleFromLabels } from "../cli/agent-dispatch.ts";
import { KIT, STATUS } from "../gitlab/labels.ts";

describe("roleFromLabels", () => {
  it("maps kit::spec to scaffolder", () => {
    expect(roleFromLabels([KIT.spec, STATUS.draft])).toBe("scaffolder");
    expect(roleFromLabels([KIT.spec, STATUS.ready])).toBe("scaffolder");
  });

  it("maps draft task to planner and ready task to developer", () => {
    expect(roleFromLabels([KIT.task, STATUS.draft])).toBe("planner");
    expect(roleFromLabels([KIT.task, STATUS.ready])).toBe("developer");
  });

  it("prefers reviewer/tester statuses", () => {
    expect(roleFromLabels([KIT.task, STATUS.readyForReview])).toBe("reviewer");
    expect(roleFromLabels([KIT.task, STATUS.testing])).toBe("tester");
  });
});
