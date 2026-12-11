import { spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Relative to the repo root, where vitest runs (as `src/agents/shared.test.ts` reads `src/agents`).
const SERVICE = "layers/memory-flat-wiki/service.sh";

/**
 * Run the service script as `writeShellApplication` does (errexit, nounset,
 * pipefail) with a fake `mem` that prints its argv and the env it was given.
 */
function runService(env: Record<string, string>) {
  return runServiceRaw(env).stdout.trim().split("\n");
}

function runServiceRaw(env: Record<string, string>) {
  const bin = mkdtempSync(join(tmpdir(), "mem-layer-"));
  const fake = join(bin, "mem");
  writeFileSync(
    fake,
    [
      "#!/bin/sh",
      'echo "argv: $*"',
      'echo "MEM_ROOT=${MEM_ROOT:-}"',
      'echo "MEM_REMOTE=${MEM_REMOTE:-}"',
      'echo "MEM_GIT_TOKEN=${MEM_GIT_TOKEN:-}"',
      "",
    ].join("\n"),
  );
  chmodSync(fake, 0o755);
  const run = spawnSync(
    "bash",
    ["-o", "errexit", "-o", "nounset", "-o", "pipefail", SERVICE],
    {
      env: { PATH: `${bin}:${process.env.PATH ?? ""}`, HOME: "/home/agent", ...env },
      encoding: "utf8",
    },
  );
  expect(run.stderr).toBe("");
  expect(run.status).toBe(0);
  return run;
}

describe("memory-flat-wiki service", () => {
  it("serves no memory and clones nothing on the builtin backend", () => {
    expect(runService({ MEM_LISTEN: "127.0.0.1:41234" })).toEqual([
      "argv: mcp --system none --http 127.0.0.1:41234 --harness flue",
      "MEM_ROOT=",
      "MEM_REMOTE=",
      "MEM_GIT_TOKEN=",
    ]);
  });

  it("serves the group's flat-wiki repo with the role's token on the layer backend", () => {
    expect(
      runService({
        KIT_MEMORY_BACKEND: "layer",
        MEM_LISTEN: "127.0.0.1:41234",
        GITLAB_HOST: "gitlab.example",
        KIT_MEMORY_GROUP: "team",
        GITLAB_TOKEN: "role-pat",
      }),
    ).toEqual([
      "argv: mcp --system flat-wiki --http 127.0.0.1:41234 --harness flue",
      "MEM_ROOT=/home/agent/.mem/flat-wiki",
      "MEM_REMOTE=https://gitlab.example/team/kit-memory-flat-wiki.git",
      "MEM_GIT_TOKEN=role-pat",
    ]);
  });

  it("defaults to slopkit on the agency instance and the declared port", () => {
    expect(runService({ KIT_MEMORY_BACKEND: "layer" })).toEqual([
      "argv: mcp --system flat-wiki --http 127.0.0.1:7341 --harness flue",
      "MEM_ROOT=/home/agent/.mem/flat-wiki",
      "MEM_REMOTE=https://gitlab.techtailors.net/slopkit/kit-memory-flat-wiki.git",
      "MEM_GIT_TOKEN=",
    ]);
  });

  it("honours KIT_MEMORY_PROJECT like memoryProjectFromEnv", () => {
    expect(
      runService({
        KIT_MEMORY_BACKEND: "layer",
        KIT_MEMORY_GROUP: "team",
        KIT_MEMORY_PROJECT: "wiki",
      })[2],
    ).toBe("MEM_REMOTE=https://gitlab.techtailors.net/team/wiki.git");
  });

  it("resolves the group like memoryGroupFromEnv", () => {
    const remote = (env: Record<string, string>) =>
      runService({ KIT_MEMORY_BACKEND: "layer", ...env })[2];
    expect(remote({ CI_PROJECT_NAMESPACE: "ns", CI_PROJECT_PATH: "p/x" })).toBe(
      "MEM_REMOTE=https://gitlab.techtailors.net/ns/kit-memory-flat-wiki.git",
    );
    expect(remote({ CI_PROJECT_PATH: "a/b/proj" })).toBe(
      "MEM_REMOTE=https://gitlab.techtailors.net/a/b/kit-memory-flat-wiki.git",
    );
    expect(remote({ KIT_MEMORY_GROUP: "g", CI_PROJECT_NAMESPACE: "ns" })).toBe(
      "MEM_REMOTE=https://gitlab.techtailors.net/g/kit-memory-flat-wiki.git",
    );
  });

  it("drops a preset remote and token on the builtin backend", () => {
    expect(
      runService({
        MEM_LISTEN: "127.0.0.1:41234",
        MEM_REMOTE: "https://example.test/x.git",
        MEM_BRANCH: "dev",
        MEM_GIT_TOKEN: "preset-token",
      }),
    ).toEqual([
      "argv: mcp --system none --http 127.0.0.1:41234 --harness flue",
      "MEM_ROOT=",
      "MEM_REMOTE=",
      "MEM_GIT_TOKEN=",
    ]);
  });

  it("keeps a preset remote and token over the GitLab-derived ones", () => {
    expect(
      runService({
        KIT_MEMORY_BACKEND: "layer",
        MEM_LISTEN: "127.0.0.1:41234",
        GITLAB_HOST: "gitlab.example",
        GITLAB_TOKEN: "role-pat",
        MEM_REMOTE: "https://other.example/g/wiki.git",
        MEM_GIT_TOKEN: "preset-token",
      }),
    ).toEqual([
      "argv: mcp --system flat-wiki --http 127.0.0.1:41234 --harness flue",
      "MEM_ROOT=/home/agent/.mem/flat-wiki",
      "MEM_REMOTE=https://other.example/g/wiki.git",
      "MEM_GIT_TOKEN=preset-token",
    ]);
  });

  it("serves the group's tiered repo when the session was created tiered", () => {
    expect(
      runService({
        KIT_MEMORY_BACKEND: "layer",
        KIT_MEMORY_SYSTEM: "tiered",
        MEM_LISTEN: "127.0.0.1:41234",
        GITLAB_HOST: "gitlab.example",
        KIT_MEMORY_GROUP: "team",
        GITLAB_TOKEN: "role-pat",
      }),
    ).toEqual([
      "argv: mcp --system tiered --http 127.0.0.1:41234 --harness flue",
      "MEM_ROOT=/home/agent/.mem/tiered",
      "MEM_REMOTE=https://gitlab.example/team/kit-memory-tiered.git",
      "MEM_GIT_TOKEN=role-pat",
    ]);
  });

  it("names the tiered repo by KIT_MEMORY_TIERED_PROJECT, never KIT_MEMORY_PROJECT", () => {
    const tiered = { KIT_MEMORY_BACKEND: "layer", KIT_MEMORY_SYSTEM: "tiered" };
    expect(runService({ ...tiered, KIT_MEMORY_PROJECT: "wiki" })[2]).toBe(
      "MEM_REMOTE=https://gitlab.techtailors.net/slopkit/kit-memory-tiered.git",
    );
    expect(runService({ ...tiered, KIT_MEMORY_TIERED_PROJECT: "notes" })[2]).toBe(
      "MEM_REMOTE=https://gitlab.techtailors.net/slopkit/notes.git",
    );
  });

  it("serves the flat wiki for any other KIT_MEMORY_SYSTEM", () => {
    for (const system of ["flat-wiki", "Tiered", ""]) {
      expect(
        runService({ KIT_MEMORY_BACKEND: "layer", KIT_MEMORY_SYSTEM: system })[0],
      ).toBe("argv: mcp --system flat-wiki --http 127.0.0.1:7341 --harness flue");
    }
  });

  it("serves no memory when tiered rides without the layer", () => {
    expect(runService({ KIT_MEMORY_SYSTEM: "tiered" })[0]).toBe(
      "argv: mcp --system none --http 127.0.0.1:7341 --harness flue",
    );
  });

  it("never puts the token in argv", () => {
    const { stdout } = runServiceRaw({
      KIT_MEMORY_BACKEND: "layer",
      GITLAB_TOKEN: "role-pat",
    });
    expect(stdout.split("\n")[0]).not.toContain("role-pat");
  });
});
