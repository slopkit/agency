import { describe, expect, it } from "vitest";
import { guardianCreateEnv } from "./guardian-env.ts";

describe("guardianCreateEnv", () => {
  it("maps the guardian PAT", () => {
    expect(
      guardianCreateEnv({ KIT_TOKEN_GUARDIAN: "pat" } as NodeJS.ProcessEnv),
    ).toEqual({ GITLAB_TOKEN: "pat" });
  });

  it("ignores blank values", () => {
    expect(
      guardianCreateEnv({ KIT_TOKEN_GUARDIAN: "  " } as NodeJS.ProcessEnv),
    ).toBeUndefined();
  });

  it("returns undefined when nothing is available", () => {
    expect(guardianCreateEnv({} as NodeJS.ProcessEnv)).toBeUndefined();
  });
});
