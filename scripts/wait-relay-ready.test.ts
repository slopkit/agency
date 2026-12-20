import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = join(ROOT, "scripts", "wait-relay-ready.sh");

const WANT = "1111111111111111111111111111111111111111";
const SERVED = "2222222222222222222222222222222222222222";
const OTHER = "3333333333333333333333333333333333333333";

/**
 * Stands in for curl: records each call, then answers from the fixture dir.
 *
 * `/bin/sh` with POSIX syntax, so the stub depends on nothing but the file
 * itself: an interpreter looked up through `PATH` makes the harness depend on
 * the runner's environment instead of on what it is testing.
 */
const STUB = `#!/bin/sh
set -eu
printf '%s\\n' "$*" >> "$STUB_DIR/requests.log"
url=""
for arg in "$@"; do url="$arg"; done
case "$url" in
  */health)
    if [ -f "$STUB_DIR/health-body" ]; then
      cat "$STUB_DIR/health-body"
      exit 0
    fi
    exit 22
    ;;
  */repository/merge_base*)
    if [ -f "$STUB_DIR/forge-exit" ]; then
      exit "$(cat "$STUB_DIR/forge-exit")"
    fi
    printf '%s\\n' "$(cat "$STUB_DIR/forge-body" 2>/dev/null || echo '{}')"
    printf '%s' "$(cat "$STUB_DIR/forge-status" 2>/dev/null || echo 200)"
    exit 0
    ;;
esac
printf 'stub curl: unexpected url %s\\n' "$url" >&2
exit 1
`;

/** Records the retry spacing the loop asks for, so tests can lock it. */
const SLEEP_STUB = `#!/bin/sh
printf 'SLEEP %s\\n' "$*" >> "$STUB_DIR/sleeps.log"
`;

/**
 * What the gate already holds in the integration job: the expected revision,
 * the project, the API base, and the group token.
 */
const CI_ENV: Record<string, string> = {
  RELAY_BASE: "https://relay.test",
  RELAY_EXPECT_SHA: WANT,
  RELAY_READY_ATTEMPTS: "1",
  RELAY_READY_SLEEP_S: "0",
  CI_API_V4_URL: "https://forge.test/api/v4",
  CI_PROJECT_ID: "102",
  GITLAB_TOKEN: "s3cret-token",
};

type Fixture = ReturnType<typeof fixture>;

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "relay-gate-"));
  const bin = join(dir, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "curl"), STUB);
  chmodSync(join(bin, "curl"), 0o755);
  writeFileSync(join(bin, "sleep"), SLEEP_STUB);
  chmodSync(join(bin, "sleep"), 0o755);

  function env(overrides: Record<string, string | undefined> = {}) {
    const merged: Record<string, string> = {
      PATH: `${bin}:${process.env.PATH ?? ""}`,
      HOME: dir,
      STUB_DIR: dir,
      ...CI_ENV,
    };
    for (const [key, value] of Object.entries(overrides)) {
      if (value === undefined) delete merged[key];
      else merged[key] = value;
    }
    return merged;
  }

  function requests(): string[] {
    let log = "";
    try {
      log = readFileSync(join(dir, "requests.log"), "utf8");
    } catch {
      return [];
    }
    return log.split("\n").filter((line) => line.trim() !== "");
  }

  function setForgeBody(status: number, body: string) {
    rmSync(join(dir, "forge-exit"), { force: true });
    writeFileSync(join(dir, "forge-status"), String(status));
    writeFileSync(join(dir, "forge-body"), body);
  }

  return {
    dir,
    requests,
    healthRequests: () => requests().filter((r) => r.includes("/health")),
    sleeps: () => {
      try {
        return readFileSync(join(dir, "sleeps.log"), "utf8").trim().split("\n")
          .filter(Boolean);
      } catch {
        return [];
      }
    },
    forgeRequests: () => requests().filter((r) => r.includes("/repository/merge_base")),
    setHealth(body: string | null) {
      if (body === null) {
        rmSync(join(dir, "health-body"), { force: true });
        return;
      }
      writeFileSync(join(dir, "health-body"), body);
    },
    /** The merge-base answer: an HTTP status and the `id` it names. */
    setForge(status: number, id?: string) {
      const named = id === undefined ? "" : `"id":"${id}",`;
      setForgeBody(status, `{${named}"message":"stub"}`);
    },
    /** A merge-base answer verbatim, for the shapes GitLab really sends. */
    setForgeBody,
    /** The curl exit code for the forge read (28 = timeout, 7 = unreachable). */
    setForgeExit(code: number) {
      writeFileSync(join(dir, "forge-exit"), String(code));
    },
    /** Runs the gate the way CI does: executed, not sourced. */
    run(overrides: Record<string, string | undefined> = {}) {
      const res = spawnSync("bash", [SCRIPT], { env: env(overrides), encoding: "utf8" });
      return { status: res.status, stdout: res.stdout, stderr: res.stderr };
    },
    /**
     * Sourcing defines the decision and runs no loop and no request.
     *
     * The stub dir goes on `PATH` *inside* the shell rather than through the
     * child's environment: on the integration runner a `-c` shell re-reads the
     * system profile, which replaces `PATH` with the host's, so an inherited
     * `PATH` would quietly point the gate at the real curl.
     *
     * `$1` is this fixture's dir and `$2` the script, so the expression can name
     * its own arguments from `$3` on.
     */
    source(
      expression: string,
      options: { env?: Record<string, string | undefined>; args?: string[] } = {},
    ) {
      const res = spawnSync(
        "bash",
        [
          "-c",
          `export PATH="$1/bin:$PATH"; source "$2"; ${expression}`,
          "sourced",
          dir,
          SCRIPT,
          ...(options.args ?? []),
        ],
        { env: env(options.env), encoding: "utf8" },
      );
      return { status: res.status, stdout: res.stdout.trim(), stderr: res.stderr };
    },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

function withFixture<T>(fn: (fx: Fixture) => T): T {
  const fx = fixture();
  try {
    return fn(fx);
  } finally {
    fx.cleanup();
  }
}

function lines(text: string): string[] {
  return text.split("\n").filter((line) => line.trim() !== "");
}

describe("wait-relay-ready: readiness", () => {
  it("passes on the first attempt with today's line when the relay reports the expected commit", () => {
    withFixture((fx) => {
      fx.setHealth(`ok ${WANT}`);
      fx.setForge(200, WANT);
      const run = fx.run();
      expect(run.status).toBe(0);
      expect(lines(run.stdout).at(-1)).toBe(`relay ready: ok ${WANT}`);
      expect(fx.healthRequests()).toHaveLength(1);
      // An equal answer is decided without leaving the machine.
      expect(fx.forgeRequests()).toHaveLength(0);
    });
  });

  it("passes when the forge proves the served revision descends from the expected one", () => {
    withFixture((fx) => {
      fx.setHealth(`ok ${SERVED}`);
      fx.setForge(200, WANT);
      const run = fx.run();
      expect(run.status).toBe(0);
      const last = lines(run.stdout).at(-1) ?? "";
      expect(last).toContain(`relay ready: ok ${SERVED}`);
      expect(last).toContain("newer main commit");
      expect(last).toContain(`forge merge base ${WANT}`);
      expect(last).toContain(WANT);
      // The end of the wait reports ahead; it never calls the relay unready.
      expect(run.stderr).not.toContain("not ready");
      expect(fx.healthRequests()).toHaveLength(1);
    });
  });

  it("names the project and both revisions on the merge-base route, bounded in time", () => {
    withFixture((fx) => {
      fx.setHealth(`ok ${SERVED}`);
      fx.setForge(200, WANT);
      fx.run();
      const calls = fx.forgeRequests();
      expect(calls).toHaveLength(1);
      expect(calls[0]).toContain(
        `/projects/102/repository/merge_base?refs[]=${WANT}&refs[]=${SERVED}`,
      );
      expect(calls[0]).toContain("--max-time");
      // The token travels through curl's config stream, not its argv.
      expect(fx.requests().join("\n")).not.toContain("s3cret-token");
    });
  });

  it("keeps waiting the whole budget for an older, unrelated, or other-branch revision", () => {
    withFixture((fx) => {
      fx.setHealth(`ok ${OTHER}`);
      fx.setForge(200, "4444444444444444444444444444444444444444");
      const run = fx.run({ RELAY_READY_ATTEMPTS: "2", RELAY_READY_SLEEP_S: undefined });
      expect(run.status).toBe(1);
      expect(lines(run.stdout).filter((l) => l.includes("wrong revision"))).toHaveLength(2);
      // Two attempts, plus the not-ready tail's health dump (unchanged).
      expect(fx.healthRequests()).toHaveLength(3);
      expect(fx.forgeRequests()).toHaveLength(2);
      // Each cycle stays the default 6s: the sleep is what the attempt's reads
      // left of it, so a slow forge cannot stretch the wait.
      const spacing = fx.sleeps().map((line) => Number(line.replace("SLEEP ", "")));
      expect(spacing).toHaveLength(2);
      for (const seconds of spacing) {
        expect(seconds).toBeGreaterThan(5.5);
        expect(seconds).toBeLessThanOrEqual(6);
      }
      expect(run.stderr).toContain(
        `ERROR: relay not ready at https://relay.test (expected commit ${WANT})`,
      );
      // A wait that is merely behind makes no claim about `main`.
      expect(run.stdout).not.toContain("newer main commit");
    });
  });

  it("keeps waiting and names a rate-limited forge answer", () => {
    withFixture((fx) => {
      fx.setHealth(`ok ${SERVED}`);
      fx.setForge(429);
      const run = fx.run({ RELAY_READY_ATTEMPTS: "2" });
      expect(run.status).toBe(1);
      const attempts = lines(run.stdout).filter((l) => l.includes("unverifiable"));
      expect(attempts).toHaveLength(2);
      expect(attempts[0]).toContain("429");
      expect(fx.forgeRequests()).toHaveLength(2);
      expect(run.stderr).toContain("ERROR: relay not ready");
    });
  });

  it("keeps waiting and names a refused forge answer", () => {
    withFixture((fx) => {
      fx.setHealth(`ok ${SERVED}`);
      fx.setForge(403);
      const run = fx.run();
      expect(run.status).toBe(1);
      expect(lines(run.stdout).at(-1)).toContain("403");
      expect(run.stderr).toContain("ERROR: relay not ready");
    });
  });

  it("keeps waiting and names a timed-out forge read", () => {
    withFixture((fx) => {
      fx.setHealth(`ok ${SERVED}`);
      fx.setForgeExit(28);
      const run = fx.run();
      expect(run.status).toBe(1);
      expect(lines(run.stdout).at(-1)).toContain("timed out");
      expect(run.stderr).toContain("ERROR: relay not ready");
    });
  });

  it("keeps waiting and names an unreachable forge", () => {
    withFixture((fx) => {
      fx.setHealth(`ok ${SERVED}`);
      fx.setForgeExit(7);
      const run = fx.run();
      expect(run.status).toBe(1);
      expect(lines(run.stdout).at(-1)).toContain("unreachable");
    });
  });

  it("waits on a relay that answers nothing, without asking the forge", () => {
    withFixture((fx) => {
      fx.setHealth(null);
      const run = fx.run({ RELAY_READY_ATTEMPTS: "2" });
      expect(run.status).toBe(1);
      expect(lines(run.stdout).filter((l) => l.includes("waiting for relay…")))
        .toHaveLength(2);
      expect(fx.forgeRequests()).toHaveLength(0);
    });
  });

  it("says once that ancestry cannot be checked, and behaves as the gate always has", () => {
    withFixture((fx) => {
      fx.setHealth(`ok ${SERVED}`);
      fx.setForge(200, WANT);
      const run = fx.run({ GITLAB_TOKEN: undefined, RELAY_READY_ATTEMPTS: "2" });
      expect(run.status).toBe(1);
      const out = lines(run.stdout);
      expect(out.filter((l) => l.includes("ancestry cannot be checked"))).toHaveLength(1);
      expect(out.filter((l) => l.includes("wrong revision"))).toHaveLength(2);
      expect(fx.forgeRequests()).toHaveLength(0);
    });
  });
});

describe("wait-relay-ready: strict equality", () => {
  it("does not pass a descendant revision when exact equality is demanded", () => {
    withFixture((fx) => {
      fx.setHealth(`ok ${SERVED}`);
      fx.setForge(200, WANT);
      const run = fx.run({ RELAY_STRICT_SHA: "1" });
      expect(run.status).toBe(1);
      expect(fx.forgeRequests()).toHaveLength(0);
      expect(run.stderr).toContain(
        `ERROR: relay not ready at https://relay.test (expected commit ${WANT})`,
      );
      expect(run.stdout).not.toContain("newer main commit");
    });
  });

  it("still passes equality when exact equality is demanded", () => {
    withFixture((fx) => {
      fx.setHealth(`ok ${WANT}`);
      const run = fx.run({ RELAY_STRICT_SHA: "1" });
      expect(run.status).toBe(0);
      expect(lines(run.stdout).at(-1)).toBe(`relay ready: ok ${WANT}`);
      expect(fx.forgeRequests()).toHaveLength(0);
    });
  });
});

describe("wait-relay-ready: the decision without a relay", () => {
  /**
   * The child's own words, so a runner-dependent failure explains itself: what
   * it exited with, what it said, where it looks for curl, and what the stub
   * was asked.
   */
  const diagnose = (
    fx: Fixture,
    out: { status: number | null; stderr: string },
  ) => {
    const probe = fx.source(
      'printf "PATH=%s\\n" "$PATH"; printf "BASH=%s\\n" "$BASH_VERSION"; ' +
        'printf "STUB_DIR=%s\\n" "${STUB_DIR:-unset}"; ' +
        'printf "executable=%s\\n" "$([ -x "${STUB_DIR:-}/bin/curl" ] && echo yes || echo no)"; ' +
        'printf "curl=%s\\n" "$(command -v curl 2>&1)"; ' +
        'printf "type=%s\\n" "$(type curl 2>&1)"',
    );
    return [
      `child exit: ${String(out.status)}`,
      `child stderr: ${out.stderr.trim() || "(empty)"}`,
      `child probe: ${probe.stdout || "(no output)"} / ${probe.stderr.trim()}`,
      `parent PATH: ${process.env.PATH ?? "(unset)"}`,
      `stub: ${fx.dir}/bin/curl`,
      `requests: ${fx.requests().join(" | ") || "(none)"}`,
    ].join("\n");
  };

  /** The decision, from a child that only sources the script. */
  const check = (
    fx: Fixture,
    body: string,
    expected: string,
    env: Record<string, string | undefined> = {},
  ) => {
    const out = fx.source('relay_freshness "$3"', { env, args: [body] });
    const detail = diagnose(fx, out);
    expect(out.status, detail).toBe(0);
    expect(out.stdout, detail).toBe(expected);
  };

  it("sourcing makes no request and prints nothing of its own", () => {
    withFixture((fx) => {
      const out = fx.source("echo sourced");
      expect(out.status, diagnose(fx, out)).toBe(0);
      expect(out.stdout).toBe("sourced");
      expect(fx.requests()).toEqual([]);
    });
  });

  it("decides equality, ancestry, and another revision", () => {
    withFixture((fx) => {
      check(fx, `ok ${WANT}`, "fresh equal");
      expect(fx.requests()).toEqual([]);

      fx.setForge(200, WANT);
      check(fx, `ok ${SERVED}`, `fresh ahead ${WANT}`);

      fx.setForge(200, OTHER);
      check(fx, `ok ${SERVED}`, "not-fresh different");
    });
  });

  it("calls a forge that cannot answer no answer, never a pass", () => {
    withFixture((fx) => {
      fx.setForge(429);
      check(fx, `ok ${SERVED}`, "no-answer forge-http-429");
      check(fx, "", "no-answer relay");
      check(fx, `ok ${SERVED}`, "not-fresh strict", { RELAY_STRICT_SHA: "1" });
      check(fx, `ok ${SERVED}`, "no-answer forge-not-configured", {
        GITLAB_TOKEN: undefined,
      });
    });
  });

  it("does not pass an answer that names no merge base", () => {
    withFixture((fx) => {
      fx.setForge(200);
      check(fx, `ok ${SERVED}`, "no-answer forge-no-id");

      fx.setForgeExit(28);
      check(fx, `ok ${SERVED}`, "no-answer forge-timeout");
    });
  });

  it("treats an answer that is not a commit id as not fresh, without a request", () => {
    withFixture((fx) => {
      check(fx, "ok not-a-sha", "not-fresh not-a-revision");
      expect(fx.forgeRequests()).toEqual([]);
    });
  });

  it("reads the merge base from the answer's own id, not from a commit message", () => {
    withFixture((fx) => {
      // The merge-base answer is the commit object; its title and message are
      // commit text and can carry anything, including the pattern we parse.
      const answer = JSON.stringify({
        id: WANT,
        short_id: WANT.slice(0, 8),
        title: "parser",
        message: `quote "id":"${OTHER}" in the parser`,
      });
      fx.setForgeBody(200, answer);
      check(fx, `ok ${SERVED}`, `fresh ahead ${WANT}`);
    });
  });

  it("accepts the group token a hand run holds", () => {
    withFixture((fx) => {
      fx.setForge(200, WANT);
      check(fx, `ok ${SERVED}`, `fresh ahead ${WANT}`, {
        GITLAB_TOKEN: undefined,
        GITLAB_GROUP_ACCESS_TOKEN: "group-token",
      });
      expect(fx.forgeRequests()).toHaveLength(1);
    });
  });
});

describe("wait-relay-ready: a preview deploy", () => {
  /**
   * The review deploy's shape: no RELAY_BASE, the host it handed the app, exact
   * equality, two attempts so the budget is visible in the log.
   */
  const PREVIEW_ENV: Record<string, string | undefined> = {
    RELAY_BASE: undefined,
    RELAY_PUBLIC_ORIGIN: "https://kit-relay-rev-branch.slopkit.dev",
    RELAY_PREVIEW: "1",
    RELAY_READY_ATTEMPTS: "2",
    RELAY_READY_SLEEP_S: "0",
  };

  it("reds the job that deployed it, naming host and commit, when nothing serves", () => {
    withFixture((fx) => {
      // The measured failure: the ingress answers 503 through curl's exit code.
      fx.setHealth(null);
      const run = fx.run(PREVIEW_ENV);
      expect(run.status).toBe(1);
      const verdict = lines(run.stderr).filter((l) => l.startsWith("ERROR: preview"));
      // One line: the host, the deployed commit, and the one thing the gate can
      // rule out. A cause is not claimed — the cluster is invisible from here.
      expect(verdict).toHaveLength(1);
      expect(verdict[0]).toContain("https://kit-relay-rev-branch.slopkit.dev");
      expect(verdict[0]).toContain(WANT);
      expect(verdict[0]).toContain("not implicated");
      expect(run.stderr).not.toContain("ERROR: relay not ready");
      expect(fx.healthRequests().length).toBeGreaterThanOrEqual(2);
      expect(fx.forgeRequests()).toHaveLength(0);
    });
  });

  it("passes when the preview serves the deployed commit, on the host the deploy named", () => {
    withFixture((fx) => {
      fx.setHealth(`ok ${WANT}`);
      const run = fx.run(PREVIEW_ENV);
      expect(run.status).toBe(0);
      expect(lines(run.stdout).at(-1)).toBe(`relay ready: ok ${WANT}`);
      expect(fx.healthRequests()).toHaveLength(1);
      expect(fx.healthRequests()[0]).toContain(
        "https://kit-relay-rev-branch.slopkit.dev/health",
      );
      // The decision never leaves the machine, so the gate carries no token.
      expect(fx.forgeRequests()).toHaveLength(0);
    });
  });

  it("does not accept another commit, even though a forge read could prove ancestry", () => {
    withFixture((fx) => {
      fx.setHealth(`ok ${SERVED}`);
      // In tolerant mode this would prove SERVED contains WANT and pass it.
      fx.setForge(200, WANT);
      const run = fx.run(PREVIEW_ENV);
      expect(run.status).toBe(1);
      expect(fx.forgeRequests()).toHaveLength(0);
      expect(lines(run.stdout).filter((l) => l.includes("wrong revision")))
        .toHaveLength(2);
      expect(lines(run.stderr).find((l) => l.startsWith("ERROR: preview")))
        .toContain(WANT);
    });
  });

  it("bounds each health read by the spacing, so a silent preview costs one cycle", () => {
    withFixture((fx) => {
      fx.setHealth(null);
      fx.run({ ...PREVIEW_ENV, RELAY_READY_ATTEMPTS: "1", RELAY_READY_SLEEP_S: "6" });
      expect(fx.healthRequests()[0]).toContain("--max-time 6");
    });
  });

  it("bounds the read with ten seconds when the spacing is not one", () => {
    withFixture((fx) => {
      fx.setHealth(null);
      fx.run({ ...PREVIEW_ENV, RELAY_READY_ATTEMPTS: "1" });
      // curl reads `--max-time 0` as "no limit", which is the opposite of a
      // bound; a spacing that is not a positive number must not produce one.
      expect(fx.healthRequests()[0]).toContain("--max-time 10");
    });
  });
});

describe("wait-relay-ready: the retry spacing", () => {
  const spacing = (
    spentUs: number,
    overrides: Record<string, string | undefined> = {},
  ) =>
    withFixture((fx) =>
      fx.source(`spacing_after ${spentUs}`, { env: overrides }).stdout
    );

  it("gives back the whole spacing when the attempt spent nothing", () => {
    expect(spacing(0, { RELAY_READY_SLEEP_S: "6" })).toBe("6.000");
    expect(spacing(0, { RELAY_READY_SLEEP_S: "0" })).toBe("0.000");
  });

  it("subtracts what the attempt spent, so the cycle keeps its length", () => {
    const six = { RELAY_READY_SLEEP_S: "6" };
    expect(spacing(1_200_000, six)).toBe("4.800");
    expect(spacing(5_000_000, six)).toBe("1.000");
    expect(spacing(5_999_000, six)).toBe("0.001");
  });

  it("never goes negative when a read outlasts the spacing", () => {
    expect(spacing(9_000_000, { RELAY_READY_SLEEP_S: "6" })).toBe("0.000");
  });

  it("keeps the cycle's length for a fractional spacing too", () => {
    const half = { RELAY_READY_SLEEP_S: "0.5" };
    expect(spacing(0, half)).toBe("0.500");
    expect(spacing(300_000, half)).toBe("0.200");
    expect(spacing(1_000_000, half)).toBe("0.000");
  });

  it("hands a spacing that is not a number to sleep unchanged", () => {
    expect(spacing(0, { RELAY_READY_SLEEP_S: "6s" })).toBe("6s");
  });
});

const CI = readFileSync(join(ROOT, ".gitlab-ci.yml"), "utf8");

/** Body of a top-level job block, from its key to the next line at column 0. */
function jobBlock(name: string): string {
  const lines = CI.split("\n");
  const start = lines.findIndex((l) => l === `${name}:`);
  if (start < 0) throw new Error(`job ${name} not found`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^[^\s#]/.test(l) || l.startsWith("#"));
  return (end < 0 ? rest : rest.slice(0, end)).join("\n");
}

/** The entries of a job's `script:` list, in the order GitLab runs them. */
function scriptItems(block: string): string[] {
  const lines = block.split("\n");
  const at = lines.findIndex((l) => /^\s+script:$/.test(l));
  if (at < 0) throw new Error("no script:");
  const items: string[] = [];
  for (const line of lines.slice(at + 1)) {
    const item = /^\s+- (.*)$/.exec(line);
    if (item) items.push(item[1].trim());
    else if (line.trim() && !/^\s{4,}/.test(line)) break;
  }
  return items;
}

describe("wait-relay-ready: the review deploy runs it", () => {
  it("composes the component's deploy script, then gates on the preview", () => {
    const items = scriptItems(jobBlock("deploy_review"));
    // `script:` is replaced, not merged: a job that lost the reference would
    // either ship nothing or drift from the component on its next bump.
    expect(items).toEqual([
      "relay_origin=$(bash scripts/relay-preview-name.sh)",
      'export RELAY_PUBLIC_ORIGIN="https://${relay_origin}.slopkit.dev"',
      "!reference [.push:deploy, script]",
      "bash scripts/wait-relay-ready.sh",
    ]);
  });

  it("gates in script, because a failing after_script still exits 0", () => {
    const job = jobBlock("deploy_review");
    expect(job).not.toMatch(/^\s+after_script:/m);
    // A copy of the deploy command is the drift this avoids.
    expect(job).not.toContain("run-deploy.sh");
    // Swallowing the verdict would make the gate a log line.
    expect(job).not.toMatch(/\|\|\s*(true|:)/);
  });

  it("asks for the preview mode and the three-minute budget", () => {
    const job = jobBlock("deploy_review");
    expect(job).toContain('RELAY_PREVIEW: "1"');
    expect(job).toContain('RELAY_READY_ATTEMPTS: "30"');
    expect(job).toContain('RELAY_READY_SLEEP_S: "6"');
    // The gate asks the host the deploy gave the app, and the commit defaults
    // to CI_COMMIT_SHA — the variable deploy.nix stamps into the preview, so
    // equality is exact by construction rather than by another declaration.
    // Push cuts a long app name to 63 characters, so the origin is computed
    // from the same rule, and before the deploy reads it.
    expect(job).toContain("scripts/relay-preview-name.sh");
    expect(job).not.toMatch(/^\s+RELAY_PUBLIC_ORIGIN:/m);
    expect(job).not.toMatch(/RELAY_STRICT_SHA|RELAY_BASE|RELAY_EXPECT_SHA/);
  });

  it("shares the review resource group with the stop job", () => {
    const group = (block: string) =>
      /^\s+resource_group:\s*(\S+)/m.exec(block)?.[1];
    expect(group(jobBlock("deploy_review"))).toBe("kit-relay-review");
    // GitLab offers an environment's stop action only when the stop job names
    // the deploy's resource group. Without it a wedged preview has no way out
    // that does not need kubectl.
    expect(group(jobBlock("stop_review"))).toBe(
      group(jobBlock("deploy_review")),
    );
  });
});
