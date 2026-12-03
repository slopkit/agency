import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  classifyPublishCall,
  decidePublishRun,
  parseCall,
  REF_SHAPE,
  run,
  shapeRefusalLine,
  STOP,
  CONTINUE,
  type PublishCallRecord,
} from "./publish-shape.ts";

/** The refusal the CLI prints for a ref it cannot parse, verbatim. */
function refusal(ref: string): string {
  return `error: invalid image '${ref}' — tags use ':' (name:tag); '@' names a runner\n`;
}

const AGENT_REF = "repo.slopkit.dev/agents/agency-developer:latest";

function recorded(output: string, ref = AGENT_REF, status = 1): PublishCallRecord {
  return { ref, status, output };
}

describe("classifyPublishCall", () => {
  it("reads a zero status as a written tag, whatever the output says", () => {
    const verdict = classifyPublishCall(recorded(refusal(AGENT_REF), AGENT_REF, 0));
    expect(verdict.outcome).toBe("published");
  });

  it("recognises the CLI's own refusal of the ref this call tried", () => {
    const verdict = classifyPublishCall(recorded(refusal(AGENT_REF)));
    expect(verdict.outcome).toBe("shape-refusal");
    expect(verdict.refusedRef).toBe(AGENT_REF);
    expect(verdict.detail).toContain(REF_SHAPE);
  });

  it("finds the refusal inside a longer kept output", () => {
    // The call's output is `tee`d whole: the refusal can sit under other lines.
    const verdict = classifyPublishCall(
      recorded(`rig: resolving layers\n${refusal(AGENT_REF)}`),
    );
    expect(verdict.outcome).toBe("shape-refusal");
  });

  it("does not stop on a refusal that names some other ref", () => {
    // A refusal about a ref this run is not writing is that ref's failure, not
    // a verdict on the shape every ref here shares.
    const verdict = classifyPublishCall(
      recorded(refusal("repo.slopkit.dev/agents/agency-tester@latest")),
    );
    expect(verdict.outcome).toBe("failed");
    expect(verdict.refusedRef).toBe(
      "repo.slopkit.dev/agents/agency-tester@latest",
    );
  });

  it("treats a failure with no refusal line as a plain failure", () => {
    // A registry failure exits 1 exactly like a refusal: the category comes
    // from the line, never the code.
    const verdict = classifyPublishCall(
      recorded(`error: could not publish '${AGENT_REF}' from 1 candidate(s)\n`),
    );
    expect(verdict.outcome).toBe("failed");
  });

  it("treats a budget trip with no output as a plain failure", () => {
    const verdict = classifyPublishCall(recorded("", AGENT_REF, 124));
    expect(verdict.outcome).toBe("failed");
    expect(verdict.detail).toContain("124");
  });
});

describe("decidePublishRun", () => {
  it("continues over a run where every call wrote its tag", () => {
    const decision = decidePublishRun(
      [
        recorded("", AGENT_REF, 0),
        recorded("", "repo.slopkit.dev/agents/agency-developer:1a2b3c4", 0),
      ],
      2,
    );
    expect(decision).toEqual({
      stop: false,
      refused: 0,
      attempted: 2,
      published: 2,
      skipped: 0,
    });
  });

  it("continues over failures that are not the shape", () => {
    const decision = decidePublishRun(
      [
        recorded("", AGENT_REF, 0),
        recorded("error: could not publish 'x' from 1 candidate(s)"),
      ],
      22,
    );
    expect(decision.stop).toBe(false);
    expect(decision.skipped).toBe(20);
  });

  it("stops over a mixed set as soon as one refusal is in it", () => {
    const decision = decidePublishRun(
      [
        recorded("", AGENT_REF, 0),
        recorded("", "repo.slopkit.dev/agents/agency-developer:1a2b3c4", 0),
        recorded(refusal("repo.slopkit.dev/agents/agency-reviewer:latest"), "repo.slopkit.dev/agents/agency-reviewer:latest"),
      ],
      22,
    );
    expect(decision).toMatchObject({
      stop: true,
      refused: 1,
      attempted: 3,
      published: 2,
      skipped: 19,
    });
  });

  it("counts every refused call in an all-refused set", () => {
    // What the loop would see if it kept going: the count is over the records,
    // not over the one call that ended it.
    const decision = decidePublishRun(
      [
        recorded(refusal(AGENT_REF)),
        recorded(refusal("repo.slopkit.dev/agents/agency-developer:1a2b3c4"), "repo.slopkit.dev/agents/agency-developer:1a2b3c4"),
        recorded(refusal("repo.slopkit.dev/agents/agency-tester:latest"), "repo.slopkit.dev/agents/agency-tester:latest"),
      ],
      22,
    );
    expect(decision.stop).toBe(true);
    expect(decision.refused).toBe(3);
    expect(decision.attempted).toBe(3);
    expect(decision.skipped).toBe(19);
  });

  it("never reports a negative skip when the plan undercounts the calls", () => {
    const decision = decidePublishRun([recorded("", AGENT_REF, 0)], 0);
    expect(decision.skipped).toBe(0);
  });
});

describe("shapeRefusalLine", () => {
  it("names the shape, the CLI that refused it and the counts, in one line", () => {
    const decision = decidePublishRun(
      [recorded("", AGENT_REF, 0), recorded(refusal(AGENT_REF))],
      22,
    );
    const line = shapeRefusalLine(decision, "0.5.1");
    expect(line).toBe(
      "ERROR: publish-agents shape refusal: refs must be name:tag, cli=0.5.1 refused=1 attempted=2 skipped=20",
    );
    // A publish ref never carries `@`; the line that explains a refusal must
    // not hand a reader the separator that caused it.
    expect(line).not.toContain("@");
  });

  it("says the version is unknown rather than printing nothing for it", () => {
    const decision = decidePublishRun([recorded(refusal(AGENT_REF))], 22);
    expect(shapeRefusalLine(decision, "")).toContain("cli=unknown");
  });
});

describe("parseCall", () => {
  it("splits a ref, a status and the file holding the output", () => {
    const dir = mkdtempSync(join(tmpdir(), "publish-shape-"));
    try {
      const file = join(dir, "call.log");
      writeFileSync(file, refusal(AGENT_REF));
      const record = parseCall(`${AGENT_REF}|1|${file}`);
      expect(record).toEqual({
        ref: AGENT_REF,
        status: 1,
        output: refusal(AGENT_REF),
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads a success with no output file", () => {
    expect(parseCall(`${AGENT_REF}|0|`)).toEqual({
      ref: AGENT_REF,
      status: 0,
      output: "",
    });
  });

  it("refuses a value it cannot split", () => {
    expect(parseCall(AGENT_REF)).toMatchObject({ error: expect.any(String) });
    expect(parseCall(`${AGENT_REF}|x|`)).toMatchObject({
      error: expect.any(String),
    });
    expect(parseCall("|1|/tmp/x")).toMatchObject({ error: expect.any(String) });
  });
});

describe("run", () => {
  const quiet = { log: () => {}, logError: () => {} };

  /** Run the check over one call whose kept output is `output`. */
  function callWith(
    output: string,
    status = 1,
    log: (line: string) => void = () => {},
  ): number {
    const dir = mkdtempSync(join(tmpdir(), "publish-shape-"));
    try {
      const file = join(dir, "call.log");
      writeFileSync(file, output);
      return run({
        args: ["--planned", "22", "--cli", "0.5.1", "--call", `${AGENT_REF}|${status}|${file}`],
        log,
        logError: () => {},
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it("continues silently when no call was refused", () => {
    const lines: string[] = [];
    expect(callWith("error: could not publish 'x' from 1 candidate(s)", 1, (line) => lines.push(line)))
      .toBe(CONTINUE);
    expect(lines).toEqual([]);
  });

  it("stops with the one line when a call was refused", () => {
    const lines: string[] = [];
    expect(callWith(refusal(AGENT_REF), 1, (line) => lines.push(line))).toBe(
      STOP,
    );
    expect(lines).toEqual([
      "ERROR: publish-agents shape refusal: refs must be name:tag, cli=0.5.1 refused=1 attempted=1 skipped=21",
    ]);
  });

  it("reports a misconfiguration instead of a stop", () => {
    // The shell reads 3 as "stop" and anything else as "no decision": a usage
    // error must never end a run, or a missing flag would leave tags unwritten.
    const errors: string[] = [];
    const code = run({
      args: [],
      ...quiet,
      logError: (line) => errors.push(line),
    });
    expect(code).not.toBe(STOP);
    expect(code).not.toBe(CONTINUE);
    expect(errors[0]).toContain("--planned is required");
  });
});
