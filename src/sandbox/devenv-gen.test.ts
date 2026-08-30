import { describe, expect, it } from "vitest";
import {
  buildDevenvImports,
  generateDevenvYaml,
} from "./devenv-gen.ts";

describe("buildDevenvImports", () => {
  const agencyRoot = "/opt/agency";

  it("orders common → role → project → local overlay when project included", () => {
    expect(
      buildDevenvImports({
        agencyRoot,
        role: "developer",
        projectHasDevenv: true,
        includeProject: true,
      }),
    ).toEqual([
      "/opt/agency/agent-devenv/common",
      "/opt/agency/agent-devenv/roles/developer",
      "./repo",
      ".",
    ]);
  });

  it("skips project when includeProject is false", () => {
    expect(
      buildDevenvImports({
        agencyRoot,
        role: "planner",
        projectHasDevenv: true,
        includeProject: false,
      }),
    ).toEqual([
      "/opt/agency/agent-devenv/common",
      "/opt/agency/agent-devenv/roles/planner",
      ".",
    ]);
  });

  it("skips project when projectHasDevenv is false (not an error)", () => {
    expect(
      buildDevenvImports({
        agencyRoot,
        role: "tester",
        projectHasDevenv: false,
        includeProject: true,
      }),
    ).toEqual([
      "/opt/agency/agent-devenv/common",
      "/opt/agency/agent-devenv/roles/tester",
      ".",
    ]);
  });

  it("uses role-specific paths for each agent role", () => {
    const imports = buildDevenvImports({
      agencyRoot: "/pkg",
      role: "scaffolder",
      projectHasDevenv: false,
      includeProject: true,
    });
    expect(imports[1]).toBe("/pkg/agent-devenv/roles/scaffolder");
  });
});

describe("generateDevenvYaml", () => {
  it("emits imports and secretspec enable with env provider", () => {
    const yaml = generateDevenvYaml({
      agencyRoot: "/opt/agency",
      role: "reviewer",
      projectHasDevenv: true,
      includeProject: true,
    });
    expect(yaml).toContain("imports:");
    expect(yaml).toContain("/opt/agency/agent-devenv/common");
    expect(yaml).toContain("/opt/agency/agent-devenv/roles/reviewer");
    expect(yaml).toContain("./repo");
    expect(yaml).toContain("secretspec:");
    expect(yaml).toContain("enable: true");
    expect(yaml).toContain("provider: env");
  });
});
