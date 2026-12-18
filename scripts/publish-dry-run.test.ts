import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  catalogAttribute,
  decideDryRun,
  isMissingAgentAdvice,
  MISCONFIGURED,
  run,
  type EvaluatorAnswer,
} from "./publish-dry-run.ts";

const ROLE = "agency-developer";
const DIRECTORY = "agents/agency-developer";
const ATTRIBUTE = `.#rig.catalog.agents."agency-developer"`;

function missing(role = ROLE): string {
  return `error: agent '${role}' not found (agents/${role}). Create it: rig agent new ${role}`;
}

function decide(
  buildStatus: number,
  buildOutput: string,
  roleDirs: string[] = [ROLE],
  evaluate?: (attribute: string) => EvaluatorAnswer | null,
) {
  return decideDryRun({
    buildStatus,
    buildOutput,
    role: ROLE,
    roleDirs,
    evaluate,
  });
}

describe("decideDryRun", () => {
  it("replaces the missing-agent advice with the directory, attribute and evaluator words", () => {
    const said = "error: path '/nix/store/abc-flake' is not valid";
    const seen: string[] = [];
    const decision = decide(1, `${missing()}\n`, [ROLE], (attribute) => {
      seen.push(attribute);
      return { status: 1, output: `${said}\n` };
    });
    expect(seen).toEqual([ATTRIBUTE]);
    expect(decision.exitStatus).toBe(1);
    const trace = decision.lines.join("\n");
    expect(trace).toContain(DIRECTORY);
    expect(trace).toContain(ATTRIBUTE);
    expect(trace).toContain(said);
    expect(trace).not.toContain("Create it");
    // The evaluator's own line is carried verbatim, not summarised.
    expect(decision.lines).toContain(said);
  });

  it("carries words the evaluator wrote to stderr verbatim", () => {
    const stderr = "error: experimental Nix feature 'flakes' is disabled";
    const decision = decide(1, `${missing()}\n`, [ROLE], () => ({
      status: 1,
      output: `${stderr}\n`,
    }));
    expect(decision.lines).toContain(stderr);
    expect(decision.lines.join("\n")).not.toContain("Create it");
  });

  it("keeps the tool's advice when the role directory is absent", () => {
    let asked = false;
    const decision = decide(1, `${missing()}\n`, [], () => {
      asked = true;
      return { status: 1, output: "error: evaluator should not run" };
    });
    expect(asked).toBe(false);
    expect(decision.exitStatus).toBe(1);
    expect(decision.lines).toEqual([missing()]);
  });

  it("keeps the build's output when no evaluator can run", () => {
    const output = `${missing()}\n`;
    const decision = decide(1, output, [ROLE], undefined);
    expect(decision.exitStatus).toBe(1);
    expect(decision.lines).toEqual([missing()]);
  });

  it("keeps the build's output when the evaluator answers nothing", () => {
    for (const answer of [null, { status: 1, output: "" }, { status: 1, output: "  \n" }]) {
      const decision = decide(1, `${missing()}\n`, [ROLE], () => answer);
      expect(decision.exitStatus).toBe(1);
      expect(decision.lines).toEqual([missing()]);
    }
  });

  it("does not classify a budget trip", () => {
    for (const status of [124, 137]) {
      let asked = false;
      const decision = decide(status, `${missing()}\n`, [ROLE], () => {
        asked = true;
        return { status: 1, output: "error: evaluator should not run" };
      });
      expect(asked).toBe(false);
      expect(decision.exitStatus).toBe(status);
      expect(decision.lines).toEqual([missing()]);
    }
  });

  it("leaves a failure that never claimed the role was missing unchanged", () => {
    const output = "error: builder for '/nix/store/x.drv' failed with exit code 1\n";
    let asked = false;
    const decision = decide(1, output, [ROLE], () => {
      asked = true;
      return { status: 1, output: "error: evaluator should not run" };
    });
    expect(asked).toBe(false);
    expect(decision.exitStatus).toBe(1);
    expect(decision.lines).toEqual([
      "error: builder for '/nix/store/x.drv' failed with exit code 1",
    ]);
  });

  it("keeps other build lines while dropping only the missing-agent advice", () => {
    const output = `rig: evaluating ${ROLE}\n${missing()}\nrig: build stopped\n`;
    const decision = decide(1, output, [ROLE], () => ({
      status: 1,
      output: "error: lock file is stale\n",
    }));
    expect(decision.lines.slice(0, 2)).toEqual([
      `rig: evaluating ${ROLE}`,
      "rig: build stopped",
    ]);
    expect(decision.lines.join("\n")).not.toContain("Create it");
    expect(decision.lines.at(-1)).toBe("error: lock file is stale");
  });

  it("returns the build's own status unchanged, never zero for a failed build", () => {
    const decision = decide(7, `${missing()}\n`, [ROLE], () => ({
      status: 0,
      output: "{\"name\":\"agency-developer\"}\n",
    }));
    expect(decision.exitStatus).toBe(7);
  });

  it("returns the build's output and zero for a green build", () => {
    const decision = decide(0, "rig: built agency-developer\n", [ROLE]);
    expect(decision.exitStatus).toBe(0);
    expect(decision.lines).toEqual(["rig: built agency-developer"]);
  });

  it("only matches the tool's advice for the role it names", () => {
    expect(isMissingAgentAdvice(missing(), ROLE)).toBe(true);
    expect(isMissingAgentAdvice(missing("agency-tester"), ROLE)).toBe(false);
    expect(isMissingAgentAdvice("error: builder failed", ROLE)).toBe(false);
    expect(catalogAttribute(ROLE)).toBe(ATTRIBUTE);
  });
});

describe("run", () => {
  const quiet = { log: () => {}, logError: () => {} };

  function callWith(args: string[], log: (line: string) => void = () => {}) {
    const dir = mkdtempSync(join(tmpdir(), "publish-dry-run-"));
    try {
      const file = join(dir, "build.log");
      writeFileSync(file, `${missing()}\n`);
      return run({
        args: [
          "--status",
          "1",
          "--role",
          ROLE,
          "--output",
          file,
          "--agents-dir",
          "agents",
          ...args,
        ],
        log,
        logError: () => {},
        evaluate: () => ({ status: 1, output: "error: evaluator said\n" }),
        listRoleDirs: () => [ROLE],
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("prints the classified lines and exits with the build's status", () => {
    const lines: string[] = [];
    expect(callWith([], (line) => lines.push(line))).toBe(1);
    const trace = lines.join("\n");
    expect(trace).toContain(DIRECTORY);
    expect(trace).toContain(ATTRIBUTE);
    expect(trace).toContain("error: evaluator said");
    expect(trace).not.toContain("Create it");
  });

  it("reports a misconfiguration instead of classifying a build", () => {
    const errors: string[] = [];
    const code = run({
      args: [],
      ...quiet,
      logError: (line) => errors.push(line),
    });
    expect(code).toBe(MISCONFIGURED);
    expect(errors[0]).toContain("--status is required");
  });
});
