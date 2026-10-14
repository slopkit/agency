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

  it("ignores blank values", () => {
    expect(
      operatorCreateEnv({
        KIT_TOKEN_OPERATOR: "  ",
        FLUE_DATABASE_URL: " ",
      } as NodeJS.ProcessEnv),
    ).toBeUndefined();
  });

  it("returns undefined when neither token nor DSN is present", () => {
    expect(operatorCreateEnv({} as NodeJS.ProcessEnv)).toBeUndefined();
    expect(
      operatorCreateEnv({
        GITLAB_HOST: "gitlab.example",
      } as NodeJS.ProcessEnv),
    ).toBeUndefined();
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

  it("forwards the transcripts DSN even without a token", () => {
    expect(
      operatorCreateEnv({
        FLUE_DATABASE_URL: "postgres://kit@db/flue",
      } as NodeJS.ProcessEnv),
    ).toEqual({
      FLUE_DATABASE_URL: "postgres://kit@db/flue",
      GITLAB_HOST: "gitlab.techtailors.net",
    });
  });
  it("forwards the session name when the entry point supplies it", () => {
    expect(
      operatorCreateEnv(
        { KIT_TOKEN_OPERATOR: "pat" } as NodeJS.ProcessEnv,
        { ownerSession: "agency-operator-c1" },
      ),
    ).toEqual({
      GITLAB_TOKEN: "pat",
      KIT_SESSION_NAME: "agency-operator-c1",
      GITLAB_HOST: "gitlab.techtailors.net",
    });
  });

  it("forwards the runtime pair as a pair when present", () => {
    expect(
      operatorCreateEnv({
        RIG_RUNTIME_URL: "https://rig-runtime.example",
        RIG_RUNTIME_TOKEN: "rt",
      } as NodeJS.ProcessEnv),
    ).toEqual({
      RIG_RUNTIME_URL: "https://rig-runtime.example",
      RIG_RUNTIME_TOKEN: "rt",
      GITLAB_HOST: "gitlab.techtailors.net",
    });
  });

  it("does not forward only one half of the runtime pair", () => {
    // `fromEnv` throws unless both are set, so a half-forwarded pair would
    // still leave session_stop with "runtime client not configured".
    expect(
      operatorCreateEnv({
        RIG_RUNTIME_URL: "https://rig-runtime.example",
      } as NodeJS.ProcessEnv),
    ).toBeUndefined();
    expect(
      operatorCreateEnv({
        RIG_RUNTIME_TOKEN: "rt",
      } as NodeJS.ProcessEnv),
    ).toBeUndefined();
  });

  it("ignores blank runtime values", () => {
    expect(
      operatorCreateEnv({
        RIG_RUNTIME_URL: "  ",
        RIG_RUNTIME_TOKEN: " ",
      } as NodeJS.ProcessEnv),
    ).toBeUndefined();
    expect(
      operatorCreateEnv({
        KIT_TOKEN_OPERATOR: "pat",
        RIG_RUNTIME_URL: "https://rig.example",
        RIG_RUNTIME_TOKEN: "  ",
      } as NodeJS.ProcessEnv),
    ).toEqual({
      GITLAB_TOKEN: "pat",
      GITLAB_HOST: "gitlab.techtailors.net",
    });
  });

  it("returns undefined when the session name is the only thing available", () => {
    expect(
      operatorCreateEnv({} as NodeJS.ProcessEnv, {
        ownerSession: "agency-operator-c1",
      }),
    ).toBeUndefined();
  });
});

describe("OPERATOR_REPO_URL_DEFAULT", () => {
  it("names the chat-stack clone URL that is the operator workdir", () => {
    expect(OPERATOR_REPO_URL_DEFAULT).toBe(
      "https://gitlab.techtailors.net/slopkit/chat-stack.git",
    );
  });
});

describe("OPERATOR_AGENT", () => {
  it("names the published operator image", () => {
    expect(OPERATOR_AGENT).toBe("repo.slopkit.dev/agency-operator:latest");
  });
});
