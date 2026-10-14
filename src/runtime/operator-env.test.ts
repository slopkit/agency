import { describe, expect, it } from "vitest";
import {
  OPERATOR_AGENT,
  OPERATOR_REPO_URL_DEFAULT,
  operatorCreateEnv,
} from "./operator-env.ts";

describe("operatorCreateEnv", () => {
  it("maps the operator PAT", () => {
    expect(
      operatorCreateEnv({ KIT_TOKEN_OPERATOR: "pat" } as NodeJS.ProcessEnv),
    ).toEqual({
      GITLAB_TOKEN: "pat",
      GITLAB_HOST: "gitlab.techtailors.net",
    });
  });

  it("forwards an explicit GITLAB_HOST", () => {
    expect(
      operatorCreateEnv({
        KIT_TOKEN_OPERATOR: "pat",
        GITLAB_HOST: "gitlab.example",
      } as NodeJS.ProcessEnv),
    ).toEqual({ GITLAB_TOKEN: "pat", GITLAB_HOST: "gitlab.example" });
  });

  it("forwards the transcripts DSN", () => {
    expect(
      operatorCreateEnv({
        KIT_TOKEN_OPERATOR: "pat",
        FLUE_DATABASE_URL: "postgres://kit@db:5432/kit",
      } as NodeJS.ProcessEnv),
    ).toEqual({
      GITLAB_TOKEN: "pat",
      FLUE_DATABASE_URL: "postgres://kit@db:5432/kit",
      GITLAB_HOST: "gitlab.techtailors.net",
    });
  });

  it("forwards the memory group from KIT_MEMORY_GROUP or CI_PROJECT_NAMESPACE", () => {
    expect(
      operatorCreateEnv({
        KIT_TOKEN_OPERATOR: "pat",
        KIT_MEMORY_GROUP: "slopkit",
      } as NodeJS.ProcessEnv),
    ).toEqual({
      GITLAB_TOKEN: "pat",
      KIT_MEMORY_GROUP: "slopkit",
      GITLAB_HOST: "gitlab.techtailors.net",
    });
    expect(
      operatorCreateEnv({
        KIT_TOKEN_OPERATOR: "pat",
        CI_PROJECT_NAMESPACE: "slopkit",
      } as NodeJS.ProcessEnv),
    ).toEqual({
      GITLAB_TOKEN: "pat",
      KIT_MEMORY_GROUP: "slopkit",
      GITLAB_HOST: "gitlab.techtailors.net",
    });
  });

  it("ignores blank values", () => {
    expect(
      operatorCreateEnv({
        KIT_TOKEN_OPERATOR: "  ",
        FLUE_DATABASE_URL: "",
      } as NodeJS.ProcessEnv),
    ).toBeUndefined();
  });

  it("returns undefined when neither token nor DSN is present", () => {
    expect(
      operatorCreateEnv({
        KIT_MEMORY_GROUP: "slopkit",
      } as NodeJS.ProcessEnv),
    ).toEqual({
      KIT_MEMORY_GROUP: "slopkit",
      GITLAB_HOST: "gitlab.techtailors.net",
    });
    expect(operatorCreateEnv({} as NodeJS.ProcessEnv)).toBeUndefined();
    expect(operatorCreateEnv({ GITLAB_HOST: "x" } as NodeJS.ProcessEnv))
      .toBeUndefined();
  });
});

describe("operator constants", () => {
  it("has one home for the chat-stack clone URL and the image ref", () => {
    expect(OPERATOR_REPO_URL_DEFAULT).toBe(
      "https://gitlab.techtailors.net/slopkit/chat-stack.git",
    );
    expect(OPERATOR_REPO_URL_DEFAULT.endsWith(".git")).toBe(true);
    expect(OPERATOR_AGENT).toBe("repo.slopkit.dev/agency-operator:latest");
  });
});
