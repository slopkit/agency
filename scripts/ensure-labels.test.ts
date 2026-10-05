import { describe, expect, it } from "vitest";
import { labelPayload } from "./ensure-labels.ts";

describe("labelPayload", () => {
  it("passes name, color and description to GitLab", () => {
    expect(
      labelPayload({
        name: "status::approved",
        color: "#2EBE4E",
        description: "Approved",
      }),
    ).toEqual({
      name: "status::approved",
      color: "#2EBE4E",
      description: "Approved",
    });
  });
});
