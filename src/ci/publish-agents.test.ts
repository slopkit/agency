import { spawnSync } from "node:child_process";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/** Every `agents/agency-<role>` directory: the publish loop's own input. */
const ROLE_DIRS = readdirSync("agents", { withFileTypes: true })
  .filter((e) => e.isDirectory() && e.name.startsWith("agency-"))
  .map((e) => e.name.slice("agency-".length))
  .sort();

/** `flake.nix`'s role table, which the catalog and the identities share. */
const FLAKE_ROLES = [
  ...readFileSync("flake.nix", "utf8").matchAll(
    /^\s+([a-z]+) = "Agency [a-z]+: /gm,
  ),
].map((m) => m[1]!).sort();

describe("publish-agents layout", () => {
  const sh = readFileSync("scripts/ci-publish-agents.sh", "utf8");
  const flake = readFileSync("flake.nix", "utf8");
  const roleOutputs = readFileSync("agents/role-outputs.nix", "utf8");

  it("drives locks, build, and publish through the rig CLI", () => {
    expect(sh).toContain("rig workspace update --input kit --ref");
    expect(sh).toContain("rig agent build agency-developer");
    expect(sh).not.toContain("nix flake update");
    expect(sh).not.toContain("nix flake lock");
    expect(flake).toContain("/agency-${role}/flake.nix");
    expect(roleOutputs).toContain("import ./agency-${role}/default.nix");
    for (const role of ROLE_DIRS) {
      expect(existsSync(`agents/agency-${role}/default.nix`)).toBe(true);
    }
  });

  it("takes its role list from the agents tree, and that list is the workspace's role table", () => {
    // A list typed into the script is what cost four images a day: the pinned
    // check held nine roles with `operator` missing while flake.nix declares
    // ten. Both the script and this check now read the tree.
    expect(sh).toContain("for dir in agents/agency-*/");
    expect(ROLE_DIRS.length).toBeGreaterThan(0);
    expect(ROLE_DIRS).toEqual(FLAKE_ROLES);
  });

  it("publishes one named ref per role per tag, and never --all", () => {
    // `--all` drops every agent composing a `publish = false` layer and exits 0;
    // that is the whole defect. Named refs, both tags, from the tree-derived
    // role list.
    expect(sh).not.toMatch(/rig publish --all/);
    expect(sh).not.toContain("agency-tester@");
    expect(sh).toContain('for tag in latest "$TAG"; do');
    expect(sh).toContain('ref="$HOST/agents/agency-${role}@${tag}"');
    expect(sh).toContain('./rig publish "$1" --system "$SYSTEM"');
  });

  it("reads the CLI's own verdict on the browser layers back", () => {
    // The reuse of a published layer is the CLI's `unchanged` line; the script
    // must parse it and name the layer and the role it covered, so a closure
    // fetch cannot hide in the job's wall clock.
    expect(sh).toContain("BROWSER_LAYERS=(agent-browser chromium)");
    expect(sh).toContain("rig: layer $1: unchanged");
    expect(sh).toContain("reused layer ${layer} for ${role}");
    expect(sh).toContain("was not reused for ${role}");
    // No pull step to go stale: the reuse is the CLI skipping an unchanged
    // layer, not a download into a store this build does not read.
    expect(sh).not.toMatch(/^\s*\.\/rig pull/m);
    expect(sh).not.toMatch(/^\s*\.\/rig layer add/m);
  });

  it("collects publish failures instead of exiting on the first", () => {
    expect(sh).toContain("FAILED=()");
    expect(sh).toContain('FAILED+=("$role")');
    expect(sh).toContain("publish failed for roles:");
  });

  it("reads every role's tags back against this run's start", () => {
    expect(sh).toContain("assert-publish-freshness.ts");
    expect(sh).toContain('STARTED="${CI_PIPELINE_CREATED_AT:-');
    expect(sh).toContain('--started "$STARTED"');
    // After the publishes: a read-back before the writes compares nothing.
    expect(sh.indexOf("assert-publish-freshness.ts")).toBeGreaterThan(
      sh.indexOf('for tag in latest "$TAG"; do'),
    );
  });

  it("dry-run builds the developer image, publishes nothing, reads nothing back", () => {
    expect(sh).toContain("RIG_PUBLISH_DRY_RUN");
    const dryRun = sh.slice(sh.indexOf('if [[ -n "$DRY" ]]'));
    const block = dryRun.slice(0, dryRun.indexOf("fi"));
    expect(block).toContain("rig agent build agency-developer");
    expect(block).not.toContain("rig publish");
    expect(block).not.toContain("assert-publish-freshness");
  });
});

describe("publish-agents CI rules", () => {
  const ci = readFileSync(".gitlab-ci.yml", "utf8");
  const job = ci.slice(ci.indexOf("\npublish-agents:"), ci.indexOf("\n.test_integration:"));

  it("publishes on the default branch", () => {
    expect(job).toContain('if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH');
  });

  it("dry-runs merge requests only when image inputs change", () => {
    expect(job).toContain('if: $CI_PIPELINE_SOURCE == "merge_request_event"');
    expect(job).toContain("changes:");
    expect(job).toContain("RIG_PUBLISH_DRY_RUN");
    for (const path of [
      "agents/**/*",
      "layers/**/*",
      "src/**/*",
      "package.json",
      "package-lock.json",
      "flue.config.ts",
      "db.ts",
      "scripts/ci-publish-agents.sh",
      "scripts/assert-publish-freshness.ts",
    ]) {
      expect(job).toContain(path);
    }
    expect(job).not.toContain(".slopkit");
    expect(job).not.toContain("docs/");
  });
});

/**
 * The stub `rig`. `publish` prints what the real CLI prints for the layers it
 * composes: `rig: layer <name>: unchanged (<storePath>)` for one the registry
 * already holds, and only `rig: layer <name>: evaluating` for one it writes
 * again. `LAYER_AGENT_BROWSER` / `LAYER_CHROMIUM` set the suffix of those lines.
 */
const STUB_RIG = `#!/usr/bin/env bash
echo "$*" >> "$CALL_LOG"
if [[ "$1" == "publish" ]]; then
  role="\${2#*/agents/agency-}"
  role="\${role%@*}"
  case "$role" in
    developer|operator|reviewer|tester)
      echo "rig: layer agent-browser: \${LAYER_AGENT_BROWSER:-unchanged (/nix/store/aaa-agent-browser)}" >&2
      echo "rig: layer chromium: \${LAYER_CHROMIUM:-unchanged (/nix/store/ccc-chromium)}" >&2
      ;;
    *)
      echo "rig: layer agency: unchanged (/nix/store/bbb-agency)" >&2
      ;;
  esac
fi
exit 0
`;

type ScriptRun = {
  calls: string[];
  stdout: string;
  stderr: string;
  status: number | null;
};

/**
 * Run the publish script in a temp workspace against the stub `rig` and a stub
 * `node`, and read the refs it actually wrote. A static assertion cannot see a
 * role being skipped, and the check that blessed the nine-role list is what
 * this replaces.
 */
function runPublishScript(env: Record<string, string> = {}): ScriptRun {
  const dir = mkdtempSync(join(tmpdir(), "publish-agents-"));
  try {
    mkdirSync(join(dir, "scripts"), { recursive: true });
    mkdirSync(join(dir, "bin"), { recursive: true });
    cpSync(
      "scripts/ci-publish-agents.sh",
      join(dir, "scripts/ci-publish-agents.sh"),
    );
    cpSync(
      "scripts/assert-publish-freshness.ts",
      join(dir, "scripts/assert-publish-freshness.ts"),
    );
    // The publish loop's input, and this check's: the real tree.
    cpSync("agents", join(dir, "agents"), { recursive: true });

    const log = join(dir, "calls.log");
    const stub = (name: string, body: string) => {
      writeFileSync(join(dir, "bin", name), `#!/usr/bin/env bash\n${body}\n`);
      chmodSync(join(dir, "bin", name), 0o755);
    };
    stub("node", 'echo "node $*" >> "$CALL_LOG"');
    // `nix build … nixpkgs#nodejs_26` must resolve to the stub node, so the
    // read-back runs here instead of being skipped: the script appends
    // `/bin/node` to what nix prints.
    stub("nix", `echo '${dir}'`);
    // Not named `rig`: the script downloads it to ./rig in this same directory,
    // and curl truncating its own source is a race.
    writeFileSync(join(dir, "fake-rig"), STUB_RIG);
    chmodSync(join(dir, "fake-rig"), 0o755);

    const result = spawnSync("bash", ["scripts/ci-publish-agents.sh"], {
      cwd: dir,
      encoding: "utf8",
      env: {
        // The stubs first, then the runner's own PATH: the agentix shell
        // executor keeps bash and curl outside /usr/bin, and a hardcoded PATH
        // made the spawn fail with an ENOENT the log could not explain.
        PATH: `${join(dir, "bin")}:${process.env.PATH ?? ""}`,
        CALL_LOG: log,
        // curl copies the stub in; the script downloads `rig` to ./rig itself.
        RIG_CLI_URL: `file://${join(dir, "fake-rig")}`,
        RIG_IMAGE_HOST: "repo.test",
        RIG_TAG: "1a2b3c4",
        CI_COMMIT_REF_NAME: "main",
        CI_COMMIT_SHA: "1a2b3c4",
        CI_PIPELINE_CREATED_AT: "2026-11-11T16:00:00Z",
        AWS_ACCESS_KEY_ID: "test",
        AWS_SECRET_ACCESS_KEY: "test",
        ...env,
      },
    });
    if (!existsSync(log)) {
      // The script's own words, not a bare ENOENT: a stub that never ran is a
      // different bug from a script that ran and published nothing.
      throw new Error(
        `the publish script made no calls (error=${
          result.error?.message ?? "none"
        })\nstdout:\n${result.stdout}\nstderr:\n${result.stderr}`,
      );
    }
    return {
      calls: readFileSync(log, "utf8").trim().split("\n"),
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
      status: result.status,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Budget for a test that spawns the publish script through bash. */
const SUBPROCESS_TIMEOUT_MS = 30_000;

// Copying the real agents/ tree and spawning the script through bash is
// seconds of work on an idle box and more than the 5s default on a loaded
// shared runner. The budget sits on the block, not on each test: per-test
// opt-in is how the disk-free test below was written without one and timed out
// at 5s while its two siblings, which had one, passed.
describe("publish-agents against a stub rig", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
  it("publishes both tags of every agents/ directory and reads them back", () => {
    const { calls, stdout, status } = runPublishScript();
    const published = calls.filter((c) => c.startsWith("publish "));
    const expected = ROLE_DIRS.flatMap((role) => [
      `publish repo.test/agents/agency-${role}@latest --system x86_64-linux`,
      `publish repo.test/agents/agency-${role}@1a2b3c4 --system x86_64-linux`,
    ]);
    expect(published.sort()).toEqual(expected.sort());
    expect(published.join("\n")).not.toContain("--all");

    // The read-back names every role it just published, both tags, and the
    // run's own start.
    const readBack = calls.find((c) => c.includes("assert-publish-freshness.ts"));
    expect(readBack).toBeDefined();
    expect(readBack).toContain("--started 2026-11-11T16:00:00Z");
    expect(readBack).toContain("--tag latest --tag 1a2b3c4");
    for (const role of ROLE_DIRS) expect(readBack).toContain(`--role ${role}`);

    expect(status).toBe(0);
    expect(stdout).toContain(
      `publish-agents summary: roles=${ROLE_DIRS.length} failed_calls=0 layers_reused=16 layers_not_reused=0 freshness=ok`,
    );
  });

  it("names the browser layer and the role when a publish wrote it again", () => {
    // What a changed `chromium` layer looks like: the CLI prints the evaluating
    // line and never the unchanged one.
    const { stdout, status } = runPublishScript({ LAYER_CHROMIUM: "evaluating" });
    expect(stdout).toContain(
      "WARNING: layer chromium was not reused for developer: this publish wrote a new copy",
    );
    expect(stdout).toContain(
      "WARNING: browser layer(s) not reused: developer:chromium operator:chromium reviewer:chromium tester:chromium",
    );
    // `agent-browser` was still reused: the warning is per layer, not per run.
    expect(stdout).toContain(
      "reused layer agent-browser for developer (/nix/store/aaa-agent-browser)",
    );
    expect(stdout).toContain("layers_reused=8 layers_not_reused=8");
    expect(status).toBe(0);
  });

  it("prints the disk free before and after the publishes", () => {
    const { stdout } = runPublishScript();
    expect(stdout).toMatch(/^disk free before publish: \S+$/m);
    expect(stdout).toMatch(/^disk free after publish: \S+$/m);
  });
});

