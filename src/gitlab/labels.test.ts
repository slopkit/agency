import { describe, expect, it } from "vitest";
import {
  nextLabelForRole,
  parseNextRole,
  stripNextLabels,
} from "./labels.ts";

describe("next:: helpers", () => {
  it("builds and parses role labels", () => {
    expect(nextLabelForRole("developer")).toBe("next::developer");
    expect(parseNextRole(["kit::task", "next::developer"])).toBe("developer");
    expect(parseNextRole(["kit::task"])).toBeNull();
    expect(parseNextRole(["next::nope"])).toBeNull();
  });

  it("strips next:: labels", () => {
    expect(stripNextLabels(["kit::spec", "next::scaffolder", "status::draft"]))
      .toEqual(["kit::spec", "status::draft"]);
  });
});
