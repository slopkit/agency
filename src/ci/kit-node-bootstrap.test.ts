import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

/**
 * The `.kit_node` bootstrap in the child template, run as GitLab runs it
 * (`bash` with `set -eo pipefail`) against a fake `nix`. On 2026-12-12 a broken
 * `~/.cache/nix/gitv3` entry on the agentix runner failed this build for every
 * daily lane, and the old `export PATH="$(nix build …)/bin"` hid it until
 * `node: command not found`.
 */
function bootstrapBlock(): string {
  const ci = readFileSync("templates/gitlab-ci/agentic.yml", "utf8");
  const job = ci.slice(ci.indexOf("\n.kit_node:"));
  const start = job.indexOf("  before_script:\n    - |\n") +
    "  before_script:\n    - |\n".length;
  const end = job.indexOf("\n    - node -v", start);
  return job
    .slice(start, end)
    .split("\n")
    .map((line) => line.replace(/^ {6}/, ""))
    .join("\n");
}

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function which(name: string): string {
  const found = spawnSync("bash", ["-c", `command -v ${name}`], {
    encoding: "utf8",
  }).stdout.trim();
  if (!found) throw new Error(`${name} not found`);
  return found;
}

/**
 * `mode`: `ok` builds; `broken-cache` fails while XDG_CACHE_HOME is the
 * runner's own cache and builds with any other; `down` always fails.
 */
function run(mode: "ok" | "broken-cache" | "down") {
  const bin = mkdtempSync(join(tmpdir(), "kit-node-bin-"));
  dirs.push(bin);
  for (const tool of ["mktemp", "rm"]) symlinkSync(which(tool), join(bin, tool));
  const log = join(bin, "nix.log");
  writeFileSync(
    join(bin, "nix"),
    `#!${which("bash")}
echo "cache=\${XDG_CACHE_HOME:-unset} args=$*" >> "${log}"
case "$FAKE_NIX_MODE" in
  ok) echo /nix/store/fake-nodejs-26 ;;
  broken-cache)
    if [ "\${XDG_CACHE_HOME:-}" = /runner-cache ]; then
      echo "error: opening Git repository: could not find repository" >&2; exit 1
    fi
    echo /nix/store/fake-nodejs-26 ;;
  *) echo "error: unable to download: Could not connect to server" >&2; exit 1 ;;
esac
`,
  );
  chmodSync(join(bin, "nix"), 0o755);
  const result = spawnSync(
    which("bash"),
    ["-c", `PATH="$FAKE_BIN"\nset -eo pipefail\n${bootstrapBlock()}\necho "PATH=$PATH"`],
    {
      encoding: "utf8",
      env: {
        // A host shell may rebuild PATH at startup, so the script sets it.
        FAKE_BIN: bin,
        PATH: bin,
        FAKE_NIX_MODE: mode,
        XDG_CACHE_HOME: "/runner-cache",
        CI_SERVER_HOST: "gitlab.example",
        KIT_AGENCY_PROJECT: "g/agency",
        KIT_AGENCY_REF: "main",
      },
    },
  );
  let calls: string[] = [];
  try {
    calls = readFileSync(log, "utf8").trim().split("\n");
  } catch {
    // nix never ran
  }
  return { ...result, calls };
}

describe("kit node bootstrap", () => {
  it("puts the built Node on PATH", () => {
    const { status, stdout, calls } = run("ok");
    expect(status).toBe(0);
    expect(stdout).toContain("PATH=/nix/store/fake-nodejs-26/bin:");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain(
      "--inputs-from git+https://gitlab.example/g/agency?ref=main nixpkgs#nodejs_26",
    );
  });

  it("retries a build the runner's own nix cache breaks with an empty one", () => {
    const { status, stdout, calls } = run("broken-cache");
    expect(status).toBe(0);
    expect(stdout).toContain("retrying with an empty nix cache");
    expect(stdout).toContain("PATH=/nix/store/fake-nodejs-26/bin:");
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatch(/^cache=\/runner-cache /);
    expect(calls[1]).not.toMatch(/^cache=\/runner-cache /);
  });

  it("stops with 75 and names the input when neither build works", () => {
    const { status, stdout, calls } = run("down");
    expect(status).toBe(75);
    expect(stdout).toContain(
      "could not build Node 26 from git+https://gitlab.example/g/agency?ref=main",
    );
    expect(stdout).not.toContain("PATH=");
    expect(calls).toHaveLength(2);
  });
});
