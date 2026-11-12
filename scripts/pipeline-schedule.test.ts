import { describe, expect, it } from "vitest";
import { scheduleApi } from "./pipeline-schedule.ts";

/**
 * One `scheduleApi` case covers the guardian, janitor, and webhook schedule
 * jobs: each `ensure-*-schedule.ts` takes its endpoint from here.
 */
describe("scheduleApi", () => {
  it("aims at the pipeline instance when the two variables disagree", () => {
    expect(
      scheduleApi({
        CI_API_V4_URL: "https://pipeline.example/api/v4",
        GITLAB_HOST: "session.example",
      }).api,
    ).toBe("https://pipeline.example/api/v4");
  });

  it("falls back to GITLAB_HOST when the job has no CI_API_V4_URL", () => {
    expect(scheduleApi({ GITLAB_HOST: "other.example" }).api)
      .toBe("https://other.example/api/v4");
  });

  it("keeps the current default instance when neither variable is set", () => {
    expect(scheduleApi({}).api).toBe(
      "https://gitlab.techtailors.net/api/v4",
    );
  });
});
