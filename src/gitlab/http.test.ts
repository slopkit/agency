import { describe, expect, it } from "vitest";
import { gitlabHeaders } from "./http.ts";

describe("gitlabHeaders", () => {
  it("sends a PAT as PRIVATE-TOKEN", () => {
    expect(gitlabHeaders("glpat-x")).toEqual({
      Accept: "application/json",
      "PRIVATE-TOKEN": "glpat-x",
    });
  });

  it("sends an OAuth token as a bearer token, never as PRIVATE-TOKEN", () => {
    const headers = gitlabHeaders("oauth-x", false, "bearer");
    expect(headers.Authorization).toBe("Bearer oauth-x");
    expect(headers["PRIVATE-TOKEN"]).toBeUndefined();
  });

  it("keeps both headers apart when JSON is requested", () => {
    const headers = gitlabHeaders("oauth-x", true, "bearer");
    expect(headers["Content-Type"]).toBe("application/json");
    expect(headers.Authorization).toBe("Bearer oauth-x");
  });
});
