import { describe, expect, it } from "vitest";
import { DEFAULT_MODEL, getProjectModel } from "./model.ts";

describe("getProjectModel", () => {
  it("uses hardcoded default when nothing else is set", () => {
    expect(getProjectModel({ env: {} })).toBe(DEFAULT_MODEL);
  });

  it("ignores unexpanded CI placeholders", () => {
    expect(getProjectModel({ env: { FLUE_MODEL: "${FLUE_MODEL}" } })).toBe(
      DEFAULT_MODEL,
    );
  });

  it("applies FLUE_MODEL before agent override layers are considered", () => {
    expect(
      getProjectModel({
        env: { FLUE_MODEL: "openrouter/deepseek/deepseek-v4-flash" },
      }),
    ).toBe(
      "openrouter/deepseek/deepseek-v4-flash",
    );
  });

  it("lets config override env, and agent override config", () => {
    expect(
      getProjectModel({
        env: { FLUE_MODEL: "from-env" },
        configModel: "from-config",
        agentModel: "from-agent",
      }),
    ).toBe("from-agent");
    expect(
      getProjectModel({
        env: { FLUE_MODEL: "from-env" },
        configModel: "from-config",
      }),
    ).toBe("from-config");
  });
});
