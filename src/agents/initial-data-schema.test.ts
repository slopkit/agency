import * as v from "valibot";
import { describe, expect, it } from "vitest";
import { kitAgentInitialDataSchema } from "./shared.ts";

describe("kitAgentInitialDataSchema", () => {
  it("keeps the project path and namespace the timeline writer reads", () => {
    // The runtime stores `v.safeParse(schema, triggerContext).output` as the
    // instance creation data, which is what `useInitialData()` returns, and
    // `v.object` drops undeclared keys — the trigger context carries both.
    const parsed = v.parse(kitAgentInitialDataSchema, {
      projectId: "102",
      mrIid: 23,
      role: "developer",
      projectPath: "slopkit/agency",
      namespace: "slopkit",
      message: "MR !23 kit/status labels updated",
    });

    expect(parsed?.projectPath).toBe("slopkit/agency");
    expect(parsed?.namespace).toBe("slopkit");
  });
});
