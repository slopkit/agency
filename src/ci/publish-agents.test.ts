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
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

// Each test blocks its worker in spawnSync; yield between tests so Vitest can
// service its task-update RPC (60 s timeout) on a long, loaded CI run.
afterEach(async () => {
  await new Promise<void>((resolve) => setImmediate(resolve));
});

/** Every `agents/agency-<role>` directory: the publish's own input. */
const ROLE_DIRS = readdirSync("agents", { withFileTypes: true })
  .filter((e) => e.isDirectory() && e.name.startsWith("agency-"))
  .map((e) => e.name.slice("agency-".length))
  .sort();

/** `flake.nix`'s role table, which the catalog and the identities share. */
const FLAKE_ROLES = [
  ...readFileSync("flake.nix", "utf8").matchAll(
    /^\s+([a-z-]+) = "Agency(?: [a-z]+:|'s [a-z]+ in a Pile Thread:) /gm,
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

  it("publishes every role and both tags in one call, and never --all", () => {
    // `--all` drops every agent composing a `publish = false` layer and exits 0;
    // that is the whole defect. Named images from the tree-derived role list.
    expect(sh).not.toMatch(/rig publish --all/);
    // The CLI evaluates the workspace once per call, so a loop of calls is what
    // made this job take half an hour.
    expect(sh.match(/\.\/rig publish/g)).toHaveLength(1);
    expect(sh).toContain('"${IMAGES[@]}" "${TAG_ARGS[@]}"');
    expect(sh).toContain('TAGS=(latest "$TAG")');
    // The tag follows `:`: the CLI reserved `@` for a runner in 0.5.1 and
    // refused every ref this script built for three days.
    expect(sh).toContain('echo "$HOST/agents/agency-$1"');
    expect(sh).toContain("REF_SHAPE=");
    expect(sh).not.toMatch(/\$HOST\/[^"\n]*\$1@/);
  });

  it("publishes a named layer alone with the same bounded call", () => {
    // Chromium's upload can outlast the publish of every role, so `--layer`
    // exists and a layer run writes the layer, never an agent.
    expect(sh).toContain("--layer");
    expect(sh).toContain('LAYERS+=("$2")');
    expect(sh).toContain('echo "$HOST/layers/$1"');
    expect(sh).toContain("publish ${#TARGETS[@]} layer(s) by name");
  });

  it("prints what a run would write before it needs anything a run needs", () => {
    // The shape is cheapest to check where it is built: a print run reaches no
    // CLI, no credential, no registry and no Node, and `RIG_CLI_URL` is demanded
    // after it, so the check runs in an empty environment.
    const print = sh.slice(0, sh.indexOf("RIG_CLI_URL="));
    expect(print).toContain("--print-refs");
    expect(print).toContain("target_image");
  });

  it("names the CLI version and the ref shape in the trace's first line", () => {
    const header = sh.split("\n").find((line) =>
      line.startsWith('echo "publish-agents ref=')
    );
    expect(header).toBeDefined();
    expect(header).toContain("cli=$RIG_VERSION");
    expect(header).toContain("refs=$REF_SHAPE");
    // The version is a label, never a gate: an older CLI still publishes.
    expect(sh).toContain('RIG_VERSION="unknown"');
    expect(sh).toContain("./rig --version");
  });

  it("reads the CLI's own verdict on the browser layers back", () => {
    // The reuse of a published layer is the CLI's `unchanged` line; the script
    // must parse it and name the layer, so a closure fetch cannot hide in the
    // job's wall clock.
    expect(sh).toContain("BROWSER_LAYERS=(agent-browser chromium)");
    expect(sh).toContain("reused layer ${layer}");
    expect(sh).toContain("browser layer ${layer} was not reused");
    // No pull step to go stale: the reuse is the CLI skipping an unchanged
    // layer, not a download into a store this build does not read.
    expect(sh).not.toMatch(/^\s*\.\/rig pull/m);
    expect(sh).not.toMatch(/^\s*\.\/rig layer add/m);
  });

  it("collects publish failures instead of exiting on the first", () => {
    expect(sh).toContain("FAILED=()");
    expect(sh).toContain('FAILED+=("$target")');
    expect(sh).toContain('publish failed for ${KIND}s:');
  });

  it("reads every role's tags back against this run's start", () => {
    expect(sh).toContain("assert-publish-freshness.ts");
    expect(sh).toContain('STARTED="${CI_PIPELINE_CREATED_AT:-');
    expect(sh).toContain('--started "$STARTED"');
    // After the publishes: a read-back before the writes compares nothing.
    expect(
      sh.indexOf("--experimental-strip-types scripts/assert-publish-freshness.ts"),
    ).toBeGreaterThan(sh.indexOf('"${IMAGES[@]}" --tag latest'));
  });

  it("dry-run builds the developer image, publishes nothing, reads nothing back", () => {
    expect(sh).toContain("RIG_PUBLISH_DRY_RUN");
    const dryRun = sh.slice(sh.indexOf('if [[ -n "$DRY" ]]'));
    const block = dryRun.slice(0, dryRun.indexOf("fi"));
    expect(block).toContain("rig agent build agency-developer");
    expect(block).not.toContain("rig publish");
    expect(block).not.toContain("assert-publish-freshness");
    expect(block).not.toContain("fleet-inventory");
  });

  it("bounds every rig call that can hang, with a grace behind the bound", () => {
    // The job timeout is the anonymous verdict this replaces: a bound around
    // the call is what lets the script name the step it gave up on.
    expect(sh).toContain("timeout --kill-after=");
    expect(sh).toContain('bounded "$UPDATE_BUDGET" "workspace update (kit input)"');
    expect(sh).toContain('bounded "$BUILD_BUDGET" "dry-run build agency-developer"');
    expect(sh).toContain('bounded "$PUBLISH_BUDGET" "$label"');
    // A trip is reported as a budget, not passed through as a rig failure.
    expect(sh).toContain("exceeded its ${budget}s budget");
    expect(sh).toContain("killed after a ${KILL_GRACE}s grace");
  });

  it("keeps every budget far above a warm run, and all of them inside the job", () => {
    const budgets = Object.fromEntries(
      [
        ...sh.matchAll(
          /(UPDATE|BUILD|PUBLISH)_BUDGET="\$\{KIT_PUBLISH_\w+:-(\d+)\}"/g,
        ),
      ].map((m) => [m[1]!, Number(m[2])]),
    ) as Record<"UPDATE" | "BUILD" | "PUBLISH", number>;
    // The slowest warm build measured on the traces is 43 s; ten times that.
    expect(budgets.UPDATE).toBeGreaterThanOrEqual(430);
    expect(budgets.BUILD).toBeGreaterThanOrEqual(430);
    expect(budgets.BUILD).toBeLessThan(budgets.PUBLISH);
    // The update, the publish and one repair, back to back, under the job's 2 h:
    // the last of them must still end in its own named line.
    expect(budgets.UPDATE + 2 * budgets.PUBLISH).toBeLessThan(2 * 60 * 60);
    // Overridable, which is how a check trips one in seconds.
    expect(sh).toContain("${KIT_PUBLISH_KILL_GRACE:-");
  });
});

describe("publish-agents CI jobs", () => {
  const ci = readFileSync(".gitlab-ci.yml", "utf8");
  const CI_LINES = ci.split("\n");

  /**
   * One top-level block: from its key to the next key at column 0, comments
   * dropped. Endings are asserted on keys and values, and the comment above the
   * next job names paths this block does not gate on.
   */
  function block(name: string): string {
    const lines = CI_LINES;
    const start = lines.findIndex((line) => line.startsWith(`${name}:`));
    if (start < 0) return "";
    const end = lines.findIndex(
      (line, index) => index > start && /^[A-Za-z_.][\w.:-]*:/.test(line),
    );
    return lines
      .slice(start, end < 0 ? undefined : end)
      .filter((line) => !line.trimStart().startsWith("#"))
      .join("\n");
  }

  /** The image inputs that both runs are gated on. */
  const IMAGE_INPUTS = [
    "agents/**/*",
    "layers/**/*",
    "src/**/*",
    "package.json",
    "package-lock.json",
    "flue.config.ts",
    "db.ts",
    "scripts/ci-publish-agents.sh",
    "scripts/assert-publish-freshness.ts",
    "scripts/fleet-inventory.ts",
    "scripts/publish-dry-run.ts",
  ];

  const base = block(".publish_agents");
  const publisher = block("publish-agents");
  const dryRun = block("kit-publish-dry-run");

  it("exists as two jobs over one base", () => {
    // One job serving both runs is the defect: a resource group belongs to a
    // job, and rules cannot carry a second one.
    expect(base).not.toBe("");
    expect(publisher).toContain("extends: .publish_agents");
    expect(dryRun).toContain("extends: .publish_agents");
    // Shared keys live once. `extends` replaces `rules` and `variables`, so
    // neither may sit here: a base carrying the merge request rule would hand
    // the default branch publish the dry-run flag.
    expect(base).toContain("stage: publish");
    expect(base).toContain("timeout: 2h");
    expect(base).toContain("scripts/ci-publish-agents.sh");
    expect(base).not.toContain("rules:");
    expect(base).not.toContain("variables:");
    expect(base).not.toContain("resource_group:");
  });

  it("serializes every tag-writing job, and nothing else, on kit-publish", () => {
    expect(publisher).toContain("resource_group: kit-publish");
    expect(publisher).not.toContain("kit-publish-dry-run");
    expect(ci.match(/resource_group: kit-publish$/gm) ?? []).toHaveLength(2);
    // A dry run back on this group is the wedge: it queues behind a publisher
    // that writes nothing the dry run needs.
    expect(dryRun).not.toMatch(/resource_group: kit-publish$/m);
  });

  it("runs the merge request dry run on its own group", () => {
    expect(dryRun).toContain("resource_group: kit-publish-dry-run");
    expect(dryRun).not.toMatch(/resource_group: kit-publish$/m);
    expect(dryRun).toContain('if: $CI_PIPELINE_SOURCE == "merge_request_event"');
    expect(dryRun).not.toContain('$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH');
    // Job level, so a retry of the job is still a dry run.
    expect(dryRun).toMatch(/variables:\n\s+RIG_PUBLISH_DRY_RUN: "1"/);
  });

  it("gives the merge request dry run a build budget that covers a cold store", () => {
    // A warm store builds the developer chain in under a minute; after a
    // runner cache repair the same build runs cold and the 600 s default kills
    // it. The dry-run job carries the cold-store exception, as chromium does.
    const script = readFileSync("scripts/ci-publish-agents.sh", "utf8");
    const scriptDefault = Number(
      script.match(/BUILD_BUDGET="\$\{KIT_PUBLISH_BUILD_BUDGET:-(\d+)\}"/)?.[1] ??
        "0",
    );
    const jobTimeoutHours = Number(base.match(/timeout: (\d+)h/)?.[1] ?? "0");
    const budget = Number(
      dryRun.match(/KIT_PUBLISH_BUILD_BUDGET: "(\d+)"/)?.[1] ?? "0",
    );
    expect(scriptDefault).toBeGreaterThan(0);
    expect(budget).toBeGreaterThan(scriptDefault);
    expect(budget).toBeLessThan(jobTimeoutHours * 60 * 60);
    // In the same job-level block as the dry-run flag, so a retry keeps both.
    expect(dryRun).toMatch(
      /variables:\n\s+RIG_PUBLISH_DRY_RUN: "1"\n\s+KIT_PUBLISH_BUILD_BUDGET: "\d+"/,
    );
    // No outer timeout of its own: it inherits the base's two hours.
    expect(dryRun).not.toContain("timeout:");
  });

  it("publishes on the default branch, with no dry-run flag", () => {
    expect(publisher).toContain('if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH');
    expect(publisher).not.toContain("merge_request_event");
    expect(publisher).not.toContain("RIG_PUBLISH_DRY_RUN");
  });

  it("gates both runs on one shared image path list", () => {
    const paths = block(".publish_paths");
    for (const path of IMAGE_INPUTS) expect(paths).toContain(path);
    expect(paths).not.toContain(".slopkit");
    expect(paths).not.toContain("docs/");
    for (const jobBlock of [publisher, dryRun]) {
      // Both reference the one anchored list, so neither gate can drift.
      expect(jobBlock).toContain("changes: *publish_paths");
      // The fast gate is optional in both: its rules can skip it, and a
      // required need on a job that never runs reds the pipeline instead.
      expect(jobBlock).toContain("job: test-node");
      expect(jobBlock).toContain("optional: true");
    }
  });

  it("publishes chromium alone on the default branch, before the roles", () => {
    const chromium = block("publish-chromium");
    expect(chromium).toContain("stage: publish");
    expect(chromium).toContain("scripts/ci-publish-agents.sh --layer chromium");
    expect(chromium).toContain('if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH');
    expect(chromium).not.toContain("merge_request_event");
    expect(chromium).not.toContain("RIG_PUBLISH_DRY_RUN");
    // It writes tags like the role publisher, so it takes the same lock.
    expect(chromium).toContain("resource_group: kit-publish");
    // A cold chromium closure needs more than the publish of every role does.
    const script = readFileSync("scripts/ci-publish-agents.sh", "utf8");
    const budget = Number(
      chromium.match(/KIT_PUBLISH_BUDGET: "(\d+)"/)?.[1] ?? "0",
    );
    expect(budget).toBeGreaterThan(
      Number(script.match(/PUBLISH_BUDGET="\$\{KIT_PUBLISH_BUDGET:-(\d+)\}"/)?.[1]),
    );
    // The role publisher waits for it, so the closure is cached before the
    // roles build the same layer.
    expect(publisher).toContain("job: publish-chromium");
    // Gated on its own inputs: the merge that adds the job runs it.
    expect(chromium).toContain("layers/chromium/**/*");
    expect(chromium).toContain("flake.lock");
    // `flake.nix` decides whether kit's prebuilt root is reused; a change there
    // can turn the layer back into a source build.
    expect(chromium).toContain("flake.nix");
    // The freshness read-back builds the layer card address and probes it
    // through the shared registry module, so a change there is a chromium input.
    expect(chromium).toContain("src/ci/registry.ts");
  });
});

/**
 * The stub `rig`. It speaks what the script reads back from the CLI:
 * `--version` (three lines, unless `VERSION_FAIL` makes it exit 1) and, for
 * `publish REF… --tag TAG…`, one line per layer and one `published …` line per
 * image — `rig: layer <name>: unchanged (<storePath>)` for a layer the registry
 * already holds under every tag, `… : evaluating` for one it writes again.
 * `LAYER_AGENT_BROWSER` / `LAYER_CHROMIUM` / `LAYER_PUBLISH` replace what
 * follows the name in those lines, as in `:latest: unchanged (…)`.
 * `AGENT_UNCHANGED_ON` names roles whose image the registry already holds under
 * every tag; `AGENT_LATEST_UNCHANGED_ON` those where only `latest` is kept.
 *
 * An image carrying `@` is refused the way the real CLI refuses it, before
 * anything is published, so an end-to-end run on a ref this CLI would not accept
 * cannot be green here; `REFUSE_ON` refuses one the same way. `FAIL_ON` names
 * roles whose publish fails: the CLI goes on with the others and exits 1.
 *
 * A call can also hang: `SLEEP_ON` names it by a substring of its arguments and
 * `SLEEP_FOR` is how long it sits. `TRAP_TERM_ON` makes that call ignore TERM,
 * so only the kill grace can end it. Every call is logged before it sleeps, so
 * the log still shows what the script attempted.
 *
 * The dry run's build answers `AGENT_BUILD_OUT`/`AGENT_BUILD_ERR` and exits
 * `AGENT_BUILD_STATUS` (default 0), so a red build's missing-agent line can be
 * supplied verbatim.
 */
const STUB_RIG = `#!/usr/bin/env bash
echo "$*" >> "$CALL_LOG"
if [[ -n "\${SLEEP_ON:-}" && "$*" == *"$SLEEP_ON"* ]]; then
  if [[ -n "\${TRAP_TERM_ON:-}" && "$*" == *"$TRAP_TERM_ON"* ]]; then
    trap '' TERM
  fi
  sleep "\${SLEEP_FOR:-60}"
fi
if [[ "$1" == "--version" ]]; then
  if [[ -n "\${VERSION_FAIL:-}" ]]; then
    echo "error: unknown flag --version" >&2
    exit 1
  fi
  printf 'version: %s\\nbuilt: 2026-11-30T06:20:39Z\\ncommit: 6384ed6\\n' "\${STUB_VERSION:-0.5.1}"
  exit 0
fi
refuse() {
  echo "error: invalid image '$1' — tags use ':' (name:tag); '@' names a runner" >&2
  exit 1
}
if [[ "$1" == "workspace" && "$2" == "update" ]]; then
  : > .workspace-updated
  exit 0
fi
if [[ "$1" == "agent" && "$2" == "build" ]]; then
  if [[ -n "\${AGENT_BUILD_OUT:-}" ]]; then
    printf '%s\\n' "$AGENT_BUILD_OUT"
  fi
  if [[ -n "\${AGENT_BUILD_ERR:-}" ]]; then
    printf '%s\\n' "$AGENT_BUILD_ERR" >&2
  fi
  exit "\${AGENT_BUILD_STATUS:-0}"
fi
if [[ "$1" == "publish" ]]; then
  shift
  refs=()
  tags=()
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --tag) tags+=("$2"); shift 2 ;;
      --system) shift 2 ;;
      *) refs+=("$1"); shift ;;
    esac
  done
  for ref in "\${refs[@]}"; do
    [[ "$ref" == *@* ]] && refuse "$ref"
    [[ -n "\${REFUSE_ON:-}" && "$ref" == *"$REFUSE_ON"* ]] && refuse "$ref"
  done
  layer_line() { echo "rig: layer $1\${2:-: unchanged (/nix/store/$3-$1)}" >&2; }
  if [[ "\${refs[*]}" == *agency-tester* ]]; then
    layer_line agent-browser "\${LAYER_AGENT_BROWSER:-}" aaa
    layer_line chromium "\${LAYER_CHROMIUM:-}" ccc
  fi
  status=0
  for ref in "\${refs[@]}"; do
    name="\${ref##*/}"
    if [[ "$ref" == */layers/* ]]; then
      layer_line "$name" "\${LAYER_PUBLISH:-}" ddd
      echo "published https://$ref/tags/\${tags[0]} storePath=/nix/store/ddd-$name"
      continue
    fi
    role="\${name#agency-}"
    if [[ " \${FAIL_ON:-} " == *" $role "* ]]; then
      echo "error: publish https://$ref:\${tags[0]} failed: the registry answered 500" >&2
      status=1
      continue
    fi
    if [[ " \${AGENT_UNCHANGED_ON:-} " == *" $role "* ]]; then
      echo "rig: agent $name: unchanged (/nix/store/eee-$name)" >&2
    elif [[ " \${AGENT_LATEST_UNCHANGED_ON:-} " == *" $role "* ]]; then
      echo "rig: agent $name:latest: unchanged (/nix/store/eee-$name)" >&2
      echo "rig: agent $name: writing card :\${tags[1]}" >&2
    fi
    if [[ -n "\${REGISTRY_STATE:-}" && " \${tags[*]} " == *" latest "* ]]; then
      echo "$role" >> "$REGISTRY_STATE"
    fi
    echo "published https://$ref/tags/\${tags[0]} storePath=/nix/store/eee-$name"
  done
  exit "$status"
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
 *
 * `node: false` removes both Node and nix from the spawned PATH, which is how
 * a host without Node looks: the read-back and the fleet inventory must say
 * why they could not run rather than claim the fleet is complete.
 *
 * The fleet inventory runs for real under the stub `node`, driven by a fake
 * registry read: `FLEET_MISSING` roles answer 404 until a publish of their
 * `latest` appears in `REGISTRY_STATE` (written by the stub `rig`), and are
 * still missing on the re-read; `FLEET_STILL_MISSING` roles answer 404 even
 * after a repair; `FLEET_UNREADABLE` carries `role:503` / `role:throw` answers
 * that never repair.
 *
 * `omitAgents` removes role directories after the tree is copied (the script
 * exits early on an empty role list, so the absent-directory case keeps another
 * role). `nodeUnavailable` builds a PATH without the `node` stub, which is how
 * a host where no Node resolves looks without dropping bash or the other stubs.
 */
function runPublishScript(
  env: Record<string, string> = {},
  args: string[] = [],
  options: {
    node?: boolean;
    omitAgents?: string[];
    nodeUnavailable?: boolean;
    /** Tags on the `latest` card of an image, by its path in the registry. */
    cards?: Record<string, string[]>;
  } = {},
): ScriptRun {
  const dir = mkdtempSync(join(tmpdir(), "publish-agents-"));
  try {
    mkdirSync(join(dir, "scripts"), { recursive: true });
    mkdirSync(join(dir, "bin"), { recursive: true });
    mkdirSync(join(dir, "src", "util"), { recursive: true });
    mkdirSync(join(dir, "src", "ci"), { recursive: true });
    cpSync(
      "scripts/ci-publish-agents.sh",
      join(dir, "scripts/ci-publish-agents.sh"),
    );
    cpSync(
      "scripts/assert-publish-freshness.ts",
      join(dir, "scripts/assert-publish-freshness.ts"),
    );
    cpSync(
      "scripts/fleet-inventory.ts",
      join(dir, "scripts/fleet-inventory.ts"),
    );
    cpSync("src/errors.ts", join(dir, "src", "errors.ts"));
    cpSync("src/ci/registry.ts", join(dir, "src", "ci", "registry.ts"));
    cpSync("src/util/cli-args.ts", join(dir, "src", "util", "cli-args.ts"));
    cpSync(
      "scripts/publish-dry-run.ts",
      join(dir, "scripts", "publish-dry-run.ts"),
    );
    // The publish's input, and this check's: the real tree.
    cpSync("agents", join(dir, "agents"), { recursive: true });
    for (const role of options.omitAgents ?? []) {
      rmSync(join(dir, "agents", `agency-${role}`), {
        recursive: true,
        force: true,
      });
    }

    const log = join(dir, "calls.log");
    const driver = join(dir, "fleet-driver.ts");
    writeFileSync(
      driver,
      `import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { run } from "./scripts/fleet-inventory.ts";

const marker = process.env.FLEET_READ_MARKER ?? "";
let readIndex = 0;
if (marker) {
  readIndex = existsSync(marker) ? Number(readFileSync(marker, "utf8")) : 0;
  writeFileSync(marker, String(readIndex + 1));
}
const stateFile = process.env.REGISTRY_STATE ?? "";
const state = stateFile && existsSync(stateFile)
  ? readFileSync(stateFile, "utf8").split("\\n").filter(Boolean)
  : [];
const list = (name: string) =>
  new Set(
    (process.env[name] ?? "").split(",").map((s) => s.trim()).filter(Boolean),
  );
const missing = list("FLEET_MISSING");
const stillMissing = list("FLEET_STILL_MISSING");
const unreadable = new Map(
  (process.env.FLEET_UNREADABLE ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((entry) => {
      const parts = entry.split(":");
      return [parts[0] ?? "", parts[1] ?? ""] as const;
    }),
);
const readRegistry = async (url: string) => {
  const role = /\\/agency-([a-z-]+)\\/tags\\/latest$/.exec(url)?.[1] ?? "";
  const bad = unreadable.get(role);
  if (bad === "throw") throw new Error("registry unreachable");
  if (bad !== undefined && bad !== "") return { status: Number(bad) };
  if (stillMissing.has(role)) return { status: 404 };
  if (missing.has(role)) {
    return readIndex > 0 && state.includes(role)
      ? { status: 200 }
      : { status: 404 };
  }
  return { status: 200 };
};
const scriptIndex = process.argv.findIndex((arg) =>
  arg.endsWith("fleet-inventory.ts")
);
const args = scriptIndex >= 0
  ? process.argv.slice(scriptIndex + 1)
  : process.argv.slice(2);
process.exitCode = await run({ args, readRegistry });
`,
    );

    const stub = (name: string, body: string) => {
      writeFileSync(join(dir, "bin", name), `#!/usr/bin/env bash\n${body}\n`);
      chmodSync(join(dir, "bin", name), 0o755);
    };
    if (options.node !== false) {
      // The read-back is faked; the fleet inventory and the dry run's decision
      // are the real modules under the real Node.
      stub(
        "node",
        `echo "node $*" >> "$CALL_LOG"
if [[ -n "\${NODE_SILENT:-}" ]]; then exit 0; fi
case "$*" in
  *fleet-inventory.ts*)
    if [[ -n "\${FLEET_REAL:-}\${FLEET_MISSING:-}\${FLEET_UNREADABLE:-}\${FLEET_STILL_MISSING:-}" ]]; then
      exec "$REAL_NODE" --experimental-strip-types "$FAKE_FLEET_DRIVER" "$@"
    fi
    echo "fleet-inventory fleet=16/16 missing= unreadable="
    ;;
  *publish-dry-run.ts*) exec "$REAL_NODE" "$@" ;;
esac
exit 0`,
      );
      // `nix build` resolves Node to the stub node, so the decisions run here
      // instead of being skipped: the script appends `/bin/node` to what nix
      // prints. `nix eval` answers the dry-run helper from the case's env, or
      // hangs, so the evaluator's words and its silence are both controllable.
      stub(
        "nix",
        `if [[ "$1" == "eval" ]]; then
  echo "nix $*" >> "$CALL_LOG"
  if [[ ! -f .workspace-updated ]]; then
    echo "nix eval ran outside the workspace the run updated" >&2
    exit 99
  fi
  if [[ -n "\${NIX_EVAL_SLEEP:-}" ]]; then sleep "\${NIX_EVAL_SLEEP}"; fi
  if [[ -n "\${NIX_EVAL_STDOUT:-}" ]]; then printf '%s\\n' "$NIX_EVAL_STDOUT"; fi
  if [[ -n "\${NIX_EVAL_STDERR:-}" ]]; then printf '%s\\n' "$NIX_EVAL_STDERR" >&2; fi
  status="\${NIX_EVAL_STATUS:-}"
  if [[ -z "$status" ]]; then
    if [[ -n "\${NIX_EVAL_STDERR:-}" ]]; then status=1; else status=0; fi
  fi
  exit "$status"
fi
if [[ "$1" == "build" ]]; then
  if [[ -n "\${NIX_BUILD_NONE:-}" ]]; then exit 1; fi
  echo '${dir}'
  exit 0
fi
echo '${dir}'`,
      );
    }
    // `git rev-list` answers with the commits `main` has gained since this run's.
    stub(
      "git",
      `if [[ -n "\${GIT_FAIL:-}" ]]; then exit 128; fi
if [[ "$1" == "rev-list" ]]; then printf '%s\\n' \${NEWER_COMMITS:-}; fi`,
    );
    for (const [image, tags] of Object.entries(options.cards ?? {})) {
      const card = join(dir, "registry", image, "tags", "latest");
      mkdirSync(card, { recursive: true });
      writeFileSync(
        join(card, "card.json"),
        JSON.stringify({ versions: tags.map((tag) => ({ tag })) }, null, 2),
      );
    }
    // Not named `rig`: the script downloads it to ./rig in this same directory,
    // and curl truncating its own source is a race.
    writeFileSync(join(dir, "fake-rig"), STUB_RIG);
    chmodSync(join(dir, "fake-rig"), 0o755);

    let path = `${join(dir, "bin")}:${process.env.PATH ?? ""}`;
    if (options.node === false) {
      // Coreutils and curl only: no `node` or `nix` anywhere on PATH, so the
      // script's own resolution finds neither.
      const restricted = join(dir, "restricted");
      mkdirSync(restricted, { recursive: true });
      for (
        const name of [
          "awk",
          "bash",
          "cat",
          "chmod",
          "curl",
          "date",
          "df",
          "dirname",
          "grep",
          "head",
          "mktemp",
          "rm",
          "sed",
          "sort",
          "tee",
          "timeout",
          "tr",
          "uniq",
        ]
      ) {
        const found = spawnSync("bash", ["-c", `command -v ${name}`], {
          encoding: "utf8",
        }).stdout.trim();
        if (found) symlinkSync(found, join(restricted, name));
      }
      path = `${join(dir, "bin")}:${restricted}`;
    } else if (options.nodeUnavailable) {
      // A host with no Node: keep the shell and core tools, leave `node` out.
      rmSync(join(dir, "bin", "node"), { force: true });
      const sysbin = join(dir, "sysbin");
      mkdirSync(sysbin, { recursive: true });
      const dirs = (process.env.PATH ?? "/usr/bin:/bin")
        .split(":")
        .filter(Boolean);
      for (const name of [
        "bash",
        "env",
        "chmod",
        "curl",
        "timeout",
        "sed",
        "head",
        "mktemp",
        "rm",
        "cat",
        "sleep",
      ]) {
        for (const entry of dirs) {
          const target = join(entry, name);
          if (!existsSync(target)) continue;
          try {
            symlinkSync(target, join(sysbin, name));
            break;
          } catch {
            // Another directory already supplied it; keep the first.
          }
        }
      }
      path = `${join(dir, "bin")}:${sysbin}`;
    }

    const result = spawnSync("bash", ["scripts/ci-publish-agents.sh", ...args], {
      cwd: dir,
      encoding: "utf8",
      env: {
        // The stubs first, then the runner's own PATH: the agentix shell
        // executor keeps bash and curl outside /usr/bin, and a hardcoded PATH
        // made the spawn fail with an ENOENT the log could not explain.
        PATH: path,
        CALL_LOG: log,
        REAL_NODE: process.execPath,
        FAKE_FLEET_DRIVER: driver,
        FLEET_READ_MARKER: join(dir, "fleet-reads"),
        REGISTRY_STATE: join(dir, "registry-state"),
        // curl copies the stub in; the script downloads `rig` to ./rig itself.
        RIG_CLI_URL: `file://${join(dir, "fake-rig")}`,
        RIG_IMAGE_HOST: "repo.test",
        RIG_TAG: "1a2b3c4",
        RIG_IMAGE_URL: `file://${join(dir, "registry")}`,
        CI_COMMIT_REF_NAME: "main",
        CI_DEFAULT_BRANCH: "main",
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

/**
 * The print mode, spawned with nothing a publish needs: no `RIG_CLI_URL` (a run
 * that reached the download would abort), no credential, no registry, no `nix`,
 * and no `node` of its own. Only `PATH` survives, so bash can be found.
 */
function runPrintRefs(args: string[] = [], env: Record<string, string> = {}) {
  const result = spawnSync(
    "bash",
    ["scripts/ci-publish-agents.sh", "--print-refs", ...args],
    {
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin", ...env },
    },
  );
  const stdout = result.stdout ?? "";
  return {
    lines: stdout.trim() === "" ? [] : stdout.trim().split("\n"),
    stdout,
    stderr: result.stderr ?? "",
    status: result.status,
  };
}

/** Budget for a test that spawns the publish script through bash. */
const SUBPROCESS_TIMEOUT_MS = 30_000;

// Copying the real agents/ tree and spawning the script through bash is
// seconds of work on an idle box and more than the 5s default on a loaded
// shared runner. The budget sits on the block, not on each test: per-test
// opt-in is how the disk-free test was once written without one and timed out
// at 5s while its two siblings, which had one, passed.

// The shape a publish ref must have is cheapest to check where it is built, and
// this runs on every merge request that touches the publisher: a ref the CLI
// refuses reds the MR instead of the default branch three days later.
describe("the refs a publish run would write", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
  it("prints one ref per line, `:` between name and tag, `@` nowhere", () => {
    const { lines, status, stderr } = runPrintRefs();
    expect(status).toBe(0);
    expect(stderr).toBe("");
    expect(lines).toHaveLength(ROLE_DIRS.length * 2);
    for (const line of lines) {
      expect(line).toMatch(
        /^repo\.slopkit\.dev\/agents\/agency-[a-z-]+:(latest|[0-9a-z]+)$/,
      );
      expect(line).not.toContain("@");
    }
    // Pinned, not merely shaped: the refs a reader would check by hand.
    expect(lines).toContain("repo.slopkit.dev/agents/agency-developer:latest");
    expect(lines).toContain("repo.slopkit.dev/agents/agency-developer:dev");
  });

  it("prints a layer run's refs, and nothing else", () => {
    const { lines, stdout, status } = runPrintRefs(["--layer", "chromium"]);
    expect(status).toBe(0);
    expect(lines).toEqual([
      "repo.slopkit.dev/layers/chromium:latest",
      "repo.slopkit.dev/layers/chromium:dev",
    ]);
    expect(stdout).not.toContain("@");
  });

  it("answers with no CLI, no credential and no registry", () => {
    // `RIG_CLI_URL` is demanded after the print mode, so a download here would
    // abort: a zero exit with the URL pointing nowhere is the proof it reached
    // neither the download nor anything behind it.
    const result = spawnSync(
      "bash",
      ["scripts/ci-publish-agents.sh", "--print-refs"],
      {
        encoding: "utf8",
        env: {
          PATH: process.env.PATH ?? "/usr/bin:/bin",
          RIG_CLI_URL: "file:///nonexistent/rig",
          AWS_ACCESS_KEY_ID: "leaked",
          AWS_SECRET_ACCESS_KEY: "leaked",
        },
      },
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("repo.slopkit.dev/agents/agency-developer:latest");
    expect(result.stdout).not.toContain("download");
    expect(result.stdout).not.toContain("budgets:");
    expect(result.stdout).not.toContain("leaked");
  });
});

/** The one call that publishes `images` of the stub host, as the stub logs it. */
function publishCall(images: string[], tags = ["latest", "1a2b3c4"]): string {
  return [
    "publish",
    ...images.map((image) => `repo.test/${image}`),
    ...tags.flatMap((tag) => ["--tag", tag]),
    "--system x86_64-linux",
  ].join(" ");
}

const ROLE_IMAGES = ROLE_DIRS.map((role) => `agents/agency-${role}`);

const publishCalls = (calls: string[]) =>
  calls.filter((call) => call.startsWith("publish "));

describe("publish-agents against a stub rig", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
  it("publishes both tags of every agents/ directory and reads them back", () => {
    const { calls, stdout, status } = runPublishScript();
    expect(publishCalls(calls)).toEqual([publishCall(ROLE_IMAGES)]);

    // The read-back names every role it just published, both tags, and the
    // run's own start.
    const readBack = calls.find((c) => c.includes("assert-publish-freshness.ts"));
    expect(readBack).toBeDefined();
    expect(readBack).toContain("--started 2026-11-11T16:00:00Z");
    expect(readBack).toContain("--tag latest --tag 1a2b3c4");
    for (const role of ROLE_DIRS) expect(readBack).toContain(`--role ${role}`);

    expect(status).toBe(0);
    expect(stdout).toContain(
      `publish-agents summary: roles=${ROLE_DIRS.length} published=${ROLE_DIRS.length} failed=0 unchanged=0 layers_reused=2 layers_not_reused=0 freshness=ok fleet=16/16`,
    );
    // The fleet inventory ran once against the publish host, and an all-present
    // fleet made no extra publish call.
    const inventory = calls.filter((c) =>
      c.startsWith("node ") && c.includes("fleet-inventory.ts")
    );
    expect(inventory).toHaveLength(1);
    expect(inventory[0]).toContain("--host repo.test");
    expect(stdout).not.toContain("fleet repair");
  });

  it("leaves `latest` to a newer commit that has published", () => {
    const { calls, stdout, status } = runPublishScript(
      { NEWER_COMMITS: "ffff00025678 ffff00015678" },
      [],
      { cards: { "agents/agency-developer": ["latest", "ffff0001"] } },
    );
    expect(publishCalls(calls)).toEqual([publishCall(ROLE_IMAGES, ["1a2b3c4"])]);
    const readBack = calls.find((c) => c.includes("assert-publish-freshness.ts"));
    expect(readBack).toContain("--tag 1a2b3c4");
    expect(readBack).not.toContain("--tag latest");
    expect(stdout).toContain(
      "ffff0001 is newer than this commit and has published: leaving latest alone, writing 1a2b3c4 only",
    );
    expect(status).toBe(0);
  });

  it("does the same for a layer published by name", () => {
    const { calls } = runPublishScript(
      { NEWER_COMMITS: "ffff00015678" },
      ["--layer", "chromium"],
      { cards: { "layers/chromium": ["latest", "ffff0001"] } },
    );
    expect(publishCalls(calls)).toEqual([
      publishCall(["layers/chromium"], ["1a2b3c4"]),
    ]);
  });

  it("writes both tags when the newer commit has not published, or nobody can tell", () => {
    const published = (env: Record<string, string>, tags: string[]) =>
      publishCalls(
        runPublishScript(env, [], {
          cards: { "agents/agency-developer": tags },
        }).calls,
      );
    const both = [publishCall(ROLE_IMAGES)];
    expect(published({ NEWER_COMMITS: "ffff00015678" }, ["latest", "0000aaaa"])).toEqual(both);
    expect(published({ GIT_FAIL: "1", NEWER_COMMITS: "ffff00015678" }, ["ffff0001"])).toEqual(both);
    expect(publishCalls(runPublishScript({ NEWER_COMMITS: "ffff00015678" }).calls)).toEqual(both);
  });

  it("opens the trace with the CLI version and the ref shape it will write", () => {
    // The CLI a refusal belongs to is on the first line, next to the ref, the
    // sha, the mode and the run's start — not inferred from the pipeline date.
    const { stdout } = runPublishScript();
    expect(stdout.split("\n")[0]).toBe(
      "publish-agents ref=main sha=1a2b3c4 mode=publish started=2026-11-11T16:00:00Z cli=0.5.1 refs=name:tag",
    );
    // Both other modes carry it too: a dry run and a layer run.
    const dry = runPublishScript({
      RIG_PUBLISH_DRY_RUN: "1",
      FLEET_MISSING: "developer",
    });
    expect(dry.stdout.split("\n")[0]).toContain("mode=dry-run");
    expect(dry.stdout.split("\n")[0]).toContain("cli=0.5.1 refs=name:tag");
    // A dry run reads no fleet and claims no token.
    expect(dry.calls.some((c) => c.includes("fleet-inventory.ts"))).toBe(false);
    expect(dry.stdout).not.toContain("fleet=");
    const layer = runPublishScript({}, ["--layer", "chromium"]);
    expect(layer.stdout.split("\n")[0]).toContain(
      "mode=publish started=2026-11-11T16:00:00Z cli=0.5.1 refs=name:tag",
    );
  });

  it("prints exactly the refs the run writes", () => {
    // Two spellings of one shape would drift: the print mode and the publish
    // must name the same images and tags, in the same order.
    const env = { RIG_IMAGE_HOST: "repo.test", RIG_TAG: "1a2b3c4" };
    const written = (args: string[]) =>
      publishCalls(runPublishScript(env, args).calls).flatMap((call) => {
        const words = call.split(" ").slice(1, -2);
        const images = words.slice(0, words.indexOf("--tag"));
        const tags = words.slice(images.length).filter((w) => w !== "--tag");
        return images.flatMap((image) => tags.map((tag) => `${image}:${tag}`));
      });
    for (const args of [[], ["--layer", "chromium"]]) {
      expect(runPrintRefs(args, env).lines).toEqual(written(args));
    }
  });

  it("publishes every tag when the CLI cannot report a version", () => {
    // The version is a label on the trace, never a gate on publishing.
    const { calls, stdout, status } = runPublishScript({ VERSION_FAIL: "1" });
    expect(stdout.split("\n")[0]).toContain(
      "cli=unknown refs=name:tag",
    );
    expect(publishCalls(calls)).toEqual([publishCall(ROLE_IMAGES)]);
    expect(stdout).toContain("freshness=ok");
    expect(status).toBe(0);
  });

  it("publishes a named layer alone and reads it back", () => {
    const { calls, stdout, status } = runPublishScript({}, ["--layer", "chromium"]);
    // Only the layer, both tags: a role here would build and upload every role.
    expect(publishCalls(calls)).toEqual([publishCall(["layers/chromium"])]);
    const readBack = calls.find((c) => c.includes("assert-publish-freshness.ts"));
    expect(readBack).toBeDefined();
    expect(readBack).toContain("--layer chromium");
    expect(readBack).not.toContain("--role");
    // The CLI said the layer was already there, so the read-back must accept the
    // older tag instead of calling it stale.
    expect(readBack).toContain("--unchanged chromium");
    expect(stdout).toContain("publish 1 layer(s) by name: chromium");
    expect(stdout).toContain("layers=1 published=1 failed=0 unchanged=1");
    expect(status).toBe(0);
  });

  it("accepts an older agent tag the CLI reported unchanged, and only that one", () => {
    // What job 100816 looked like: every role's image was already published, so
    // the CLI kept each `latest` card and the read-back called all eleven stale.
    const { calls, status } = runPublishScript({
      AGENT_UNCHANGED_ON: "developer tester",
    });
    const readBack = calls.find((c) => c.includes("assert-publish-freshness.ts"));
    expect(readBack).toBeDefined();
    expect(readBack).toContain("--unchanged developer --unchanged tester");
    expect(readBack!.match(/--unchanged/g)).toHaveLength(2);
    expect(status).toBe(0);
    const written = runPublishScript();
    const plain = written.calls.find((c) =>
      c.includes("assert-publish-freshness.ts")
    );
    expect(plain).not.toContain("--unchanged");
  });

  it("accepts an older `latest` when only the commit tag was written", () => {
    // The usual push: the commit did not move this role's image, so `latest`
    // stays and the new commit tag is written beside it.
    const { calls, stdout } = runPublishScript({
      AGENT_LATEST_UNCHANGED_ON: "developer",
      LAYER_CHROMIUM: ":latest: unchanged (/nix/store/ccc-chromium)",
    });
    const readBack = calls.find((c) => c.includes("assert-publish-freshness.ts"));
    expect(readBack!.match(/--unchanged \S+/g)).toEqual(["--unchanged developer"]);
    expect(stdout).toContain("reused layer chromium (/nix/store/ccc-chromium)");
    expect(stdout).toContain("unchanged=1 layers_reused=2 layers_not_reused=0");
  });

  it("asks the read-back for a fresh tag when the layer was written again", () => {
    const { calls } = runPublishScript(
      { LAYER_PUBLISH: ": evaluating" },
      ["--layer", "chromium"],
    );
    const readBack = calls.find((c) => c.includes("assert-publish-freshness.ts"));
    expect(readBack).toContain("--layer chromium");
    expect(readBack).not.toContain("--unchanged");
  });

  it("names the browser layer a publish wrote again", () => {
    // What a changed `chromium` layer looks like: the CLI prints the evaluating
    // line and never the unchanged one.
    const { stdout, status } = runPublishScript({ LAYER_CHROMIUM: ": evaluating" });
    expect(stdout).toContain(
      "WARNING: browser layer chromium was not reused: this publish wrote a new copy",
    );
    // `agent-browser` was still reused: the warning is per layer, not per run.
    expect(stdout).toContain(
      "reused layer agent-browser (/nix/store/aaa-agent-browser)",
    );
    expect(stdout).toContain("layers_reused=1 layers_not_reused=1");
    expect(status).toBe(0);
  });

  it("prints the disk free before and after the publishes", () => {
    const { stdout } = runPublishScript();
    expect(stdout).toMatch(/^disk free before publish: \S+$/m);
    expect(stdout).toMatch(/^disk free after publish: \S+$/m);
  });

  it("prints the step and its budget before every bounded call", () => {
    const { stdout } = runPublishScript();
    // The bound is the trace's own statement of what it will wait for, and the
    // first line a wedge leaves behind.
    expect(stdout).toMatch(/^budgets: update=\d+s build=\d+s publish=\d+s grace=\d+s$/m);
    expect(stdout).toMatch(
      /^rig call: workspace update \(kit input\) budget=\d+s grace=\d+s$/m,
    );
    expect(stdout).toMatch(
      /^rig call: publish 16 agent\(s\) as latest and 1a2b3c4 budget=\d+s grace=\d+s$/m,
    );
  });

  it("ends the dry run on its own terms when the build outlives its budget", () => {
    const started = Date.now();
    const { calls, stdout, status } = runPublishScript({
      RIG_PUBLISH_DRY_RUN: "1",
      KIT_PUBLISH_BUILD_BUDGET: "1",
      KIT_PUBLISH_KILL_GRACE: "2",
      SLEEP_ON: "agent build",
      SLEEP_FOR: "60",
    });
    const elapsed = Date.now() - started;
    // A budget trip, not the job timeout: the step is named and the run is over.
    expect(stdout).toContain(
      "ERROR: dry-run build agency-developer exceeded its 1s budget; killed after a 2s grace",
    );
    expect(status).toBe(124);
    // Nothing after the build: no tag written, no read-back to compare.
    expect(calls.some((call) => call.startsWith("publish "))).toBe(false);
    expect(calls.some((call) => call.includes("assert-publish-freshness.ts"))).toBe(
      false,
    );
    // A budget trip is never classified, so no evaluator is asked.
    expect(calls.some((call) => call.startsWith("nix eval"))).toBe(false);
    // 3 s of budget and grace against a build that would sit for 60.
    expect(elapsed).toBeLessThan(20_000);
  });

  it("names every role when the publish outlives its budget, and reads back what it wrote", () => {
    const { calls, stdout, status } = runPublishScript({
      KIT_PUBLISH_BUDGET: "1",
      KIT_PUBLISH_KILL_GRACE: "2",
      SLEEP_ON: "agency-developer",
      SLEEP_FOR: "60",
    });
    expect(stdout).toContain(
      "ERROR: publish 16 agent(s) as latest and 1a2b3c4 exceeded its 1s budget; killed after a 2s grace",
    );
    expect(publishCalls(calls)).toHaveLength(1);
    // The CLI writes images as it goes, so some tags may be new: only the
    // read-back can tell which.
    expect(calls.some((call) => call.includes("assert-publish-freshness.ts"))).toBe(
      true,
    );
    expect(stdout).toContain(
      `ERROR: publish failed for agents: ${ROLE_DIRS.join(" ")}`,
    );
    expect(stdout).toContain(`published=0 failed=${ROLE_DIRS.length}`);
    expect(status).toBe(1);
  });

  it("reads nothing back when the CLI refused the call", () => {
    // Nothing was written, so stale verdicts would bury the CLI's own reason.
    const { calls, stdout, status } = runPublishScript({
      REFUSE_ON: "agency-developer",
      FLEET_MISSING: "developer",
    });
    expect(publishCalls(calls)).toHaveLength(1);
    expect(stdout).toContain(
      "error: invalid image 'repo.test/agents/agency-developer'",
    );
    expect(stdout).toContain("read-back skipped");
    expect(stdout).toContain("freshness=skipped fleet=skipped");
    expect(calls.some((c) => c.includes("assert-publish-freshness.ts"))).toBe(
      false,
    );
    // No repair either, even when a role would have been reported missing.
    expect(calls.some((c) => c.includes("fleet-inventory.ts"))).toBe(false);
    expect(status).toBe(1);
  });

  it("names the role that failed and still counts the others as published", () => {
    const { calls, stdout, status } = runPublishScript({ FAIL_ON: "developer" });
    expect(stdout).toContain(
      "ERROR: publish failed for repo.test/agents/agency-developer",
    );
    expect(stdout.match(/^ERROR: publish failed for agents: .*$/m)?.[0]).toBe(
      "ERROR: publish failed for agents: developer",
    );
    expect(stdout).toContain(`published=${ROLE_DIRS.length - 1} failed=1`);
    expect(calls.some((c) => c.includes("assert-publish-freshness.ts"))).toBe(
      true,
    );
    expect(status).toBe(1);
  });

  it("takes a child that ignores TERM down within the grace, not the budget", () => {
    const started = Date.now();
    const { status } = runPublishScript({
      RIG_PUBLISH_DRY_RUN: "1",
      KIT_PUBLISH_BUILD_BUDGET: "1",
      KIT_PUBLISH_KILL_GRACE: "2",
      SLEEP_ON: "agent build",
      SLEEP_FOR: "60",
      TRAP_TERM_ON: "agent build",
    });
    const elapsed = Date.now() - started;
    expect(status).toBe(124);
    // Budget 1 s plus grace 2 s ends a child that would otherwise sit 60 s: the
    // measurement, not a text match, is what proves the KILL was sent.
    expect(elapsed).toBeLessThan(20_000);
  });
});

describe("publish-agents fleet inventory and repair", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
  const repairCall = (...roles: string[]) =>
    publishCall(roles.map((role) => `agents/agency-${role}`), ["latest"]);
  const inventoryCalls = (calls: string[]) =>
    calls.filter((call) =>
      call.startsWith("node ") && call.includes("fleet-inventory.ts")
    );

  it("repairs the missing roles' latest in one call and ends green after the re-read", () => {
    const { calls, stdout, stderr, status } = runPublishScript({
      FLEET_MISSING: "developer,tester",
    });
    expect(status).toBe(0);
    // The publish plus exactly one repair, which writes no commit tag.
    expect(publishCalls(calls)).toEqual([
      publishCall(ROLE_IMAGES),
      repairCall("developer", "tester"),
    ]);
    expect(inventoryCalls(calls)).toHaveLength(2);
    expect(stdout).toContain(
      "fleet repair: publishing latest once for developer tester",
    );
    expect(stdout).toContain(
      "rig call: repair latest of developer tester budget=3000s",
    );
    expect(stderr).toContain(
      "fleet MISSING developer@latest the registry has no such tag",
    );
    expect(stdout).toContain("freshness=ok fleet=16/16");
  });

  it("reds naming the role whose latest is still missing after one repair", () => {
    const { calls, stdout, status } = runPublishScript({
      FLEET_MISSING: "developer",
      FLEET_STILL_MISSING: "developer",
    });
    expect(status).toBe(1);
    expect(publishCalls(calls)).toHaveLength(2);
    expect(inventoryCalls(calls)).toHaveLength(2);
    expect(stdout).toContain("ERROR: fleet missing: developer");
    expect(stdout).toContain("fleet=MISSING:developer");
    expect(stdout).not.toContain("fleet=16/16");
  });

  it("makes no repair publish for an unreadable role and reds naming both", () => {
    const { calls, stdout, stderr, status } = runPublishScript({
      FLEET_UNREADABLE: "reviewer:503,tester:throw",
    });
    expect(status).toBe(1);
    expect(publishCalls(calls)).toEqual([publishCall(ROLE_IMAGES)]);
    expect(inventoryCalls(calls)).toHaveLength(1);
    expect(stdout).toContain("ERROR: fleet unreadable: reviewer tester");
    expect(stdout).toContain("fleet=UNREADABLE:reviewer,tester");
    expect(stdout).not.toContain("fleet=16/16");
    expect(stderr).toContain(
      "fleet UNREADABLE reviewer@latest the registry answered 503, so the tag could not be read",
    );
    expect(stderr).toContain(
      "fleet UNREADABLE tester@latest read failed: registry unreachable",
    );
  });

  it("repairs a missing role's agent latest from a chromium layer run", () => {
    const { calls, stdout, status } = runPublishScript(
      { FLEET_MISSING: "developer" },
      ["--layer", "chromium"],
    );
    expect(status).toBe(0);
    expect(publishCalls(calls)).toEqual([
      publishCall(["layers/chromium"]),
      repairCall("developer"),
    ]);
    expect(stdout).toContain("layers=1 published=1 failed=0");
    expect(stdout).toContain("freshness=ok fleet=16/16");
  });

  it("names the role and budget when the repair itself trips its bound", () => {
    const started = Date.now();
    const { calls, stdout, status } = runPublishScript(
      {
        FLEET_MISSING: "developer",
        KIT_PUBLISH_BUDGET: "1",
        KIT_PUBLISH_KILL_GRACE: "2",
        SLEEP_ON: "agency-developer",
        SLEEP_FOR: "60",
      },
      ["--layer", "chromium"],
    );
    const elapsed = Date.now() - started;
    expect(status).toBe(1);
    expect(publishCalls(calls)).toHaveLength(2);
    expect(stdout).toContain(
      "ERROR: repair latest of developer exceeded its 1s budget; killed after a 2s grace",
    );
    expect(stdout).toContain("fleet=MISSING:developer");
    expect(elapsed).toBeLessThan(20_000);
  });

  it("still repairs a missing role after another one failed to publish", () => {
    const { calls, stdout, status } = runPublishScript({
      FAIL_ON: "operator",
      FLEET_MISSING: "developer",
    });
    expect(status).toBe(1);
    expect(publishCalls(calls)).toEqual([
      publishCall(ROLE_IMAGES),
      repairCall("developer"),
    ]);
    expect(inventoryCalls(calls)).toHaveLength(2);
    expect(stdout).toContain("failed=1");
    expect(stdout).toContain("fleet=16/16");
  });

  it("ends red and never claims 16/16 when Node cannot be found", () => {
    const { calls, stdout, status } = runPublishScript({}, [], { node: false });
    expect(status).toBe(1);
    expect(inventoryCalls(calls)).toHaveLength(0);
    expect(stdout).toContain("ERROR: no Node to read the tags back");
    expect(stdout).toContain("freshness=red fleet=unknown");
    expect(stdout).not.toContain("fleet=16/16");
  });
});


/**
 * The one decision a red dry run makes, run end to end against the stub `rig`,
 * a `nix` stub that distinguishes `eval` from the Node-resolution build, and
 * the real helper module through the real Node.
 */
describe("publish-agents dry run names what the evaluator saw", { timeout: SUBPROCESS_TIMEOUT_MS }, () => {
  const ROLE = "agency-developer";
  const DIRECTORY = "agents/agency-developer";
  const ATTRIBUTE = '.#rig.catalog.agents."agency-developer"';
  const MISSING = `error: agent '${ROLE}' not found (${DIRECTORY}). Create it: rig agent new ${ROLE}`;
  const EVALUATOR_ERROR =
    "error: path '/nix/store/abc-source/flake.nix' is not a valid flake reference";

  it("names the role and attribute before a green build, and shows its output", () => {
    const { calls, stdout, status } = runPublishScript({
      RIG_PUBLISH_DRY_RUN: "1",
      AGENT_BUILD_OUT: "rig: built agency-developer",
    });
    expect(status).toBe(0);
    const attributeLine = stdout
      .split("\n")
      .find((line) => line.includes(`role=${ROLE}`) && line.includes(ATTRIBUTE));
    expect(attributeLine).toBeDefined();
    expect(stdout.indexOf(ATTRIBUTE)).toBeLessThan(
      stdout.indexOf("rig call: dry-run build agency-developer"),
    );
    expect(stdout).toContain("rig: built agency-developer");
    expect(calls.some((call) => call.startsWith("publish "))).toBe(false);
    expect(calls.some((call) => call.startsWith("nix eval"))).toBe(false);
  });

  it("replaces the tool's advice with the directory, attribute and evaluator words", () => {
    const { calls, stdout, status } = runPublishScript({
      RIG_PUBLISH_DRY_RUN: "1",
      AGENT_BUILD_ERR: MISSING,
      AGENT_BUILD_STATUS: "1",
      NIX_EVAL_STDERR: EVALUATOR_ERROR,
    });
    expect(status).toBe(1);
    expect(stdout).toContain(DIRECTORY);
    expect(stdout).toContain(ATTRIBUTE);
    expect(stdout).toContain(EVALUATOR_ERROR);
    // The build's advice never reaches the trace, even before the helper runs.
    expect(stdout).not.toContain("Create it");
    const evalCall = calls.find((call) => call.startsWith("nix eval "));
    expect(evalCall).toBeDefined();
    expect(evalCall).toContain(
      "--json --no-update-lock-file --no-write-lock-file",
    );
    expect(evalCall).toContain(ATTRIBUTE);
    const helperCall = calls.find((call) =>
      call.includes("scripts/publish-dry-run.ts")
    );
    expect(helperCall).toContain("--status 1");
    expect(helperCall).toContain(`--role ${ROLE}`);
  });

  it("keeps the tool's advice when the role directory is absent", () => {
    const { calls, stdout, status } = runPublishScript(
      {
        RIG_PUBLISH_DRY_RUN: "1",
        AGENT_BUILD_ERR: MISSING,
        AGENT_BUILD_STATUS: "1",
        NIX_EVAL_STDERR: EVALUATOR_ERROR,
      },
      [],
      { omitAgents: ["developer"] },
    );
    expect(status).toBe(1);
    expect(stdout).toContain(MISSING);
    expect(stdout).not.toContain(EVALUATOR_ERROR);
    expect(calls.some((call) => call.startsWith("nix eval"))).toBe(false);
  });

  it("keeps the build's output when the evaluator hangs past its bound", () => {
    const started = Date.now();
    const { stdout, status } = runPublishScript({
      RIG_PUBLISH_DRY_RUN: "1",
      AGENT_BUILD_ERR: MISSING,
      AGENT_BUILD_STATUS: "1",
      NIX_EVAL_SLEEP: "60",
      KIT_PUBLISH_BUILD_BUDGET: "1",
      KIT_PUBLISH_KILL_GRACE: "2",
    });
    const elapsed = Date.now() - started;
    expect(status).toBe(1);
    expect(stdout).toContain(MISSING);
    expect(stdout).not.toContain("exceeded its");
    expect(elapsed).toBeLessThan(20_000);
  });

  it("keeps the attribute line and the build's output when no Node resolves", () => {
    const { stdout, status } = runPublishScript(
      {
        RIG_PUBLISH_DRY_RUN: "1",
        AGENT_BUILD_ERR: MISSING,
        AGENT_BUILD_STATUS: "1",
        NIX_EVAL_STDERR: EVALUATOR_ERROR,
      },
      [],
      { nodeUnavailable: true },
    );
    expect(status).toBe(1);
    expect(stdout).toContain(`role=${ROLE}`);
    expect(stdout).toContain(MISSING);
    expect(stdout).not.toContain(EVALUATOR_ERROR);
  });

  it("keeps the build's output when the helper produces no decision", () => {
    const { stdout, status } = runPublishScript({
      RIG_PUBLISH_DRY_RUN: "1",
      AGENT_BUILD_ERR: MISSING,
      AGENT_BUILD_STATUS: "1",
      NODE_SILENT: "1",
    });
    expect(status).toBe(1);
    expect(stdout).toContain(`role=${ROLE}`);
    expect(stdout).toContain(MISSING);
  });
});
