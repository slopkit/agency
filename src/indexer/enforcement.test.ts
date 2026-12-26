import { describe, expect, it } from "vitest";
import {
  INDEXER_ENFORCED_ENV,
  INDEXER_ENFORCED_PROJECTS_ENV,
  indexerEnforcementCreateEnv,
  indexerProjectEnforced,
  indexerSessionEnforced,
} from "./enforcement.ts";
import { indexerCreateEnv } from "../runtime/indexer-env.ts";

const env = (values: Record<string, string | undefined>) =>
  values as NodeJS.ProcessEnv;

describe("indexer enforcement configuration", () => {
  it("enforces only a project named in the list, absent or empty is dry run", () => {
    const listed = env({ [INDEXER_ENFORCED_PROJECTS_ENV]: "slopkit/agency, slopkit/ui" });
    expect(indexerProjectEnforced("slopkit/agency", listed)).toBe(true);
    expect(indexerProjectEnforced("slopkit/ui", listed)).toBe(true);
    expect(indexerProjectEnforced("slopkit/rig", listed)).toBe(false);
    expect(indexerProjectEnforced("slopkit/agency", env({}))).toBe(false);
    expect(
      indexerProjectEnforced("slopkit/agency", env({ [INDEXER_ENFORCED_PROJECTS_ENV]: "" })),
    ).toBe(false);
  });

  it("falls back to the creator's CI_PROJECT_PATH for a daily lane", () => {
    expect(
      indexerProjectEnforced(undefined, env({
        CI_PROJECT_PATH: "slopkit/agency",
        [INDEXER_ENFORCED_PROJECTS_ENV]: "slopkit/agency",
      })),
    ).toBe(true);
  });

  it("carries only the resolved state in the session's create env", () => {
    const creator = env({
      KIT_TOKEN_INDEXER: "pat",
      [INDEXER_ENFORCED_PROJECTS_ENV]: "slopkit/agency",
    });
    expect(indexerEnforcementCreateEnv("slopkit/agency", creator)).toEqual({
      [INDEXER_ENFORCED_ENV]: "1",
    });
    expect(indexerEnforcementCreateEnv("slopkit/ui", creator)).toEqual({});
    expect(indexerCreateEnv(creator, { projectPath: "slopkit/agency" })).toMatchObject({
      [INDEXER_ENFORCED_ENV]: "1",
    });
    expect(indexerCreateEnv(creator, { projectPath: "slopkit/ui" })).not.toHaveProperty(
      INDEXER_ENFORCED_ENV,
    );
  });

  it("reads the session state explicitly; absent is dry run", () => {
    expect(indexerSessionEnforced(env({ [INDEXER_ENFORCED_ENV]: "1" }))).toBe(true);
    expect(indexerSessionEnforced(env({ [INDEXER_ENFORCED_ENV]: "true" }))).toBe(true);
    expect(indexerSessionEnforced(env({}))).toBe(false);
    expect(
      indexerSessionEnforced(env({ [INDEXER_ENFORCED_ENV]: "no" })),
    ).toBe(false);
  });
});
