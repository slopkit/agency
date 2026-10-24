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
