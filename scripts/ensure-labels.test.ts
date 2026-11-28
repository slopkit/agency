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

describe("the credential and the conflict branch a label write relies on", () => {
  it("carries the shared rule's credential, read from the env it is given", async () => {
    const tokens: string[] = [];
    const fetchImpl = async (
      _input: string | URL | Request,
      init?: RequestInit,
    ) => {
      const headers = init?.headers as Record<string, string>;
      tokens.push(headers["PRIVATE-TOKEN"] ?? "");
      return new Response("{}", { status: 201 });
    };
    const env = { CI_PROJECT_ID: "7", GITLAB_TOKEN: "first-token" };
    await upsertLabel(LABEL_CATALOG[0], { env, fetchImpl, dryRun: false });
    await upsertLabel(LABEL_CATALOG[0], {
      env: { ...env, GITLAB_TOKEN: "second-token" },
      fetchImpl,
      dryRun: false,
    });
    expect(tokens).toEqual(["first-token", "second-token"]);
  });

  it("updates instead of failing when the label already exists", async () => {
    const calls: string[] = [];
    const fetchImpl = async (
      _input: string | URL | Request,
      init?: RequestInit,
    ) => {
      calls.push(init?.method ?? "GET");
      return init?.method === "POST"
        ? new Response('{"message":{"name":["has already been taken"]}}', {
          status: 409,
        })
        : new Response("{}", { status: 200 });
    };
    await upsertLabel(LABEL_CATALOG[0], {
      env: { CI_PROJECT_ID: "7", GITLAB_TOKEN: "t" },
      fetchImpl,
      dryRun: false,
    });
    expect(calls).toEqual(["POST", "PUT"]);
  });
});
