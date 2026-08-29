import { describe, expect, it } from "vitest";
import { roleFromLabels } from "../cli/agent-dispatch.ts";
import { KIT, STATUS } from "../gitlab/labels.ts";

/** Re-export smoke: real coverage lives in identities.test.ts */
describe("agent-dispatch roleFromLabels re-export", () => {
  it("still resolves scaffolder", () => {
    expect(roleFromLabels([KIT.spec, STATUS.draft])).toBe("scaffolder");
  });
});
