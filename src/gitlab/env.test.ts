import { describe, expect, it } from "vitest";
import { gitlabApiUrl, gitlabBaseUrl, gitlabToken } from "./env.ts";

describe("gitlabApiUrl", () => {
  it("prefers GITLAB_HOST over an inherited CI_API_V4_URL", () => {
    expect(
      gitlabApiUrl({
        GITLAB_HOST: "gitlab.example",
        CI_API_V4_URL: "https://gitlab.com/api/v4",
      }),
    ).toBe("https://gitlab.example/api/v4");
  });

  it("falls back to CI_API_V4_URL without a trailing slash", () => {
    expect(gitlabApiUrl({ CI_API_V4_URL: "https://gitlab.example/api/v4/" }))
      .toBe("https://gitlab.example/api/v4");
  });

  it("defaults to the agency instance", () => {
    expect(gitlabApiUrl({})).toBe(
      "https://gitlab.techtailors.net/api/v4",
    );
    expect(gitlabBaseUrl({})).toBe("https://gitlab.techtailors.net");
  });
});

describe("gitlabApiUrl modes", () => {
  // The case that would have caught the divergence: one process, two instances.
  const split = {
    GITLAB_HOST: "session.example",
    CI_API_V4_URL: "https://pipeline.example/api/v4",
  };

  it("pipeline mode trusts the instance that dispatched the job", () => {
    expect(gitlabApiUrl(split, "pipeline")).toBe(
      "https://pipeline.example/api/v4",
    );
  });

  it("session mode trusts the configured host", () => {
    expect(gitlabApiUrl(split, "session")).toBe(
      "https://session.example/api/v4",
    );
  });

  it("answers with session mode when the caller names no mode", () => {
    expect(gitlabApiUrl(split)).toBe(gitlabApiUrl(split, "session"));
  });

  it("falls back to the other variable in each mode", () => {
    expect(gitlabApiUrl({ CI_API_V4_URL: "https://ci.example/api/v4/" }, "pipeline"))
      .toBe("https://ci.example/api/v4");
    expect(gitlabApiUrl({ GITLAB_HOST: "host.example" }, "pipeline"))
      .toBe("https://host.example/api/v4");
    expect(gitlabApiUrl({ CI_API_V4_URL: "https://ci.example/api/v4/" }, "session"))
      .toBe("https://ci.example/api/v4");
    expect(gitlabApiUrl({ GITLAB_HOST: "host.example" }, "session"))
      .toBe("https://host.example/api/v4");
  });

  it("keeps the default instance in both modes", () => {
    expect(gitlabApiUrl({}, "pipeline")).toBe(
      "https://gitlab.techtailors.net/api/v4",
    );
    expect(gitlabBaseUrl({}, "pipeline")).toBe("https://gitlab.techtailors.net");
  });
});

describe("gitlabToken", () => {
  it("prefers GITLAB_TOKEN", () => {
    expect(
      gitlabToken({ GITLAB_TOKEN: "own", GITLAB_GROUP_ACCESS_TOKEN: "group" }),
    ).toBe("own");
  });

  it("can prefer the group token for the memory wiki", () => {
    expect(
      gitlabToken(
        { GITLAB_TOKEN: "own", GITLAB_GROUP_ACCESS_TOKEN: "group" },
        { preferGroupToken: true },
      ),
    ).toBe("group");
  });
});
