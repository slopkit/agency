import { describe, expect, it } from "vitest";
import { LABEL_CATALOG } from "../src/gitlab/labels.ts";
import { labelPayload, upsertLabel } from "./ensure-labels.ts";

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

/** The instance a label write lands on, as the request seam saw it. */
function captureWrites() {
  const urls: string[] = [];
  return {
    urls,
    fetchImpl: async (input: string | URL | Request) => {
      urls.push(String(input));
      return new Response(JSON.stringify({ id: 1 }), { status: 201 });
    },
  };
}

describe("upsertLabel", () => {
  it("writes to the pipeline instance when CI_API_V4_URL and GITLAB_HOST disagree", async () => {
    const { urls, fetchImpl } = captureWrites();
    await upsertLabel(LABEL_CATALOG[0], {
      env: {
        GITLAB_TOKEN: "t",
        CI_PROJECT_ID: "7",
        CI_API_V4_URL: "https://pipeline.example/api/v4",
        GITLAB_HOST: "session.example",
      },
      fetchImpl,
      dryRun: false,
    });
    expect(urls).toEqual([
      "https://pipeline.example/api/v4/projects/7/labels",
    ]);
  });

  it("reaches a foreign instance when only CI_API_V4_URL is set", async () => {
    const { urls, fetchImpl } = captureWrites();
    await upsertLabel(LABEL_CATALOG[0], {
      env: {
        GITLAB_TOKEN: "t",
        CI_PROJECT_ID: "7",
        CI_API_V4_URL: "https://child.example/api/v4/",
      },
      fetchImpl,
      dryRun: false,
    });
    expect(urls[0]).toBe("https://child.example/api/v4/projects/7/labels");
  });
});
