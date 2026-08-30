import { mkdtemp, mkdir, readFile, writeFile, lstat, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildDevenvImports,
  generateDevenvYaml,
  materializeSandboxDevenv,
} from "./devenv-gen.ts";

describe("buildDevenvImports", () => {
  it("orders common → role → project when project included", () => {
    expect(
      buildDevenvImports({
        agencyRoot: "/opt/agency",
        role: "developer",
        projectHasDevenv: true,
        includeProject: true,
      }),
    ).toEqual([
      "./agent-devenv/common",
      "./agent-devenv/roles/developer",
      "./repo",
    ]);
  });

  it("skips project when includeProject is false", () => {
    expect(
      buildDevenvImports({
        agencyRoot: "/opt/agency",
        role: "planner",
        projectHasDevenv: true,
        includeProject: false,
      }),
    ).toEqual([
      "./agent-devenv/common",
      "./agent-devenv/roles/planner",
    ]);
  });

  it("skips project when projectHasDevenv is false (not an error)", () => {
    expect(
      buildDevenvImports({
        agencyRoot: "/opt/agency",
        role: "tester",
        projectHasDevenv: false,
        includeProject: true,
      }),
    ).toEqual([
      "./agent-devenv/common",
      "./agent-devenv/roles/tester",
    ]);
  });

  it("uses role-specific paths for each agent role", () => {
    const imports = buildDevenvImports({
      agencyRoot: "/pkg",
      role: "scaffolder",
      projectHasDevenv: false,
      includeProject: true,
    });
    expect(imports[1]).toBe("./agent-devenv/roles/scaffolder");
  });
});

describe("generateDevenvYaml", () => {
  it("emits relative imports and secretspec enable with env provider", () => {
    const yaml = generateDevenvYaml({
      agencyRoot: "/opt/agency",
      role: "reviewer",
      projectHasDevenv: true,
      includeProject: true,
    });
    expect(yaml).toContain("imports:");
    expect(yaml).toContain("./agent-devenv/common");
    expect(yaml).toContain("./agent-devenv/roles/reviewer");
    expect(yaml).toContain("./repo");
    expect(yaml).not.toContain("/opt/agency");
    expect(yaml).not.toMatch(/^\s*-\s*\.$/m);
    expect(yaml).toContain("secretspec:");
    expect(yaml).toContain("enable: true");
    expect(yaml).toContain("provider: env");
  });
});

describe("materializeSandboxDevenv", () => {
  let root = "";

  afterEach(async () => {
    if (root) await rm(root, { recursive: true, force: true });
    root = "";
  });

  it("copies agent-devenv + secretspec and writes devenv files", async () => {
    root = await mkdtemp(join(tmpdir(), "kit-devenv-"));
    const agency = join(root, "agency");
    const sandbox = join(root, "sandbox");
    await mkdir(join(agency, "agent-devenv", "common"), { recursive: true });
    await mkdir(join(agency, "agent-devenv", "roles", "developer"), {
      recursive: true,
    });
    await writeFile(
      join(agency, "agent-devenv", "secretspec.toml"),
      '[project]\nname = "t"\nrevision = "1.0"\n',
    );
    await writeFile(
      join(agency, "agent-devenv", "common", "devenv.nix"),
      "{ ... }: { }\n",
    );
    await mkdir(join(agency, "node_modules", "@flue"), { recursive: true });
    await mkdir(sandbox, { recursive: true });

    await materializeSandboxDevenv({
      sandboxDir: sandbox,
      agencyRoot: agency,
      role: "developer",
      projectHasDevenv: false,
      includeProject: true,
    });

    expect(await readFile(join(sandbox, "secretspec.toml"), "utf8")).toContain(
      'revision = "1.0"',
    );
    expect(await readFile(join(sandbox, "devenv.nix"), "utf8")).toContain(
      "Local overlay",
    );
    const yaml = await readFile(join(sandbox, "devenv.yaml"), "utf8");
    expect(yaml).toContain("./agent-devenv/roles/developer");
    expect(
      await readFile(
        join(sandbox, "agent-devenv", "common", "devenv.nix"),
        "utf8",
      ),
    ).toContain("{ ... }: { }");
    expect((await lstat(join(sandbox, "node_modules"))).isSymbolicLink()).toBe(
      true,
    );
  });
});
