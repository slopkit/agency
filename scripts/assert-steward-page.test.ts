import { describe, expect, it } from "vitest";
import { classifyAnswer, pagePath, pageUrl, run, stewardMemoryProject } from "./assert-steward-page.ts";

const NOW = new Date("2026-11-05T02:10:00Z");

/** Answers `codes` in order, then repeats the last one. */
function stubFetch(codes: (number | Error)[]) {
  const calls: string[] = [];
  let i = 0;
  const fetchImpl = async (input: string | URL | Request) => {
    calls.push(String(input));
    const code = codes[Math.min(i++, codes.length - 1)];
    if (code instanceof Error) throw code;
    return new Response(code === 200 ? "page" : "404 File Not Found", {
      status: code,
    });
  };
  return { fetchImpl, calls };
}

function capture(skewMs = 0) {
  const lines: string[] = [];
  const sleeps: number[] = [];
  // A moving clock: the loop's sleeps advance it, so elapsed follows the
  // sleeps the tests already assert instead of a second source of truth.
  // `skewMs` lets one test land off a whole second without stubbing time.
  let t = NOW.getTime();
  return {
    log: (...a: unknown[]) => lines.push(a.join(" ")),
    logError: (...a: unknown[]) => lines.push(a.join(" ")),
    sleep: async (ms: number) => {
      sleeps.push(ms);
      t += ms + skewMs;
    },
    now: () => new Date(t),
    lines,
    sleeps,
  };
}

function base(codes: (number | Error)[], args: string[] = [], skewMs = 0) {
  const { fetchImpl, calls } = stubFetch(codes);
  const out = capture(skewMs);
  const env = { GITLAB_HOST: "gitlab.example", GITLAB_TOKEN: "t" };
  return {
    codes,
    calls,
    out,
    env,
    run: () =>
      run({
        args,
        env,
        fetchImpl,
        sleep: out.sleep,
        log: out.log,
        logError: out.logError,
        now: out.now,
      }),
  };
}

describe("classifyAnswer", () => {
  it("gives every answer one of four classes, so nothing retries by default", () => {
    expect(classifyAnswer({ status: 200 })).toBe("present");
    expect(classifyAnswer({ status: 204 })).toBe("present");
    expect(classifyAnswer({ status: 404 })).toBe("not-yet");
    // A retry cannot change these: the request or the credential is wrong.
    expect(classifyAnswer({ status: 400 })).toBe("cannot-read");
    expect(classifyAnswer({ status: 401 })).toBe("cannot-read");
    expect(classifyAnswer({ status: 403 })).toBe("cannot-read");
    expect(classifyAnswer({ status: 422 })).toBe("cannot-read");
    // These can change between attempts.
    expect(classifyAnswer({ status: 408 })).toBe("could-not-read");
    expect(classifyAnswer({ status: 429 })).toBe("could-not-read");
    expect(classifyAnswer({ status: 500 })).toBe("could-not-read");
    expect(classifyAnswer({ status: 503 })).toBe("could-not-read");
    expect(classifyAnswer({ error: "ECONNRESET" })).toBe("could-not-read");
    expect(classifyAnswer({ error: "The operation was aborted due to timeout" }))
      .toBe("could-not-read");
  });
});

describe("assert-steward-page", () => {
  it("exits 0 and prints one present line when the first attempt answers 200", async () => {
    const t = base([200]);
    expect(await t.run()).toBe(0);
    expect(t.out.lines).toEqual([
      `attempt 1 200 ${pagePath("2026-11-05")}`,
      "steward page present: roles/steward/daily/2026-11-05.md after 1 attempt(s) (0s)",
    ]);
    expect(t.out.sleeps).toEqual([]);
    expect(t.calls).toHaveLength(1);
  });

  it("polls through 404s and exits 0 once the page lands", async () => {
    const t = base([404, 404, 200], ["--wait-s", "45", "--attempt-s", "15"]);
    expect(await t.run()).toBe(0);
    expect(t.calls).toHaveLength(3);
    expect(t.out.sleeps).toEqual([15_000, 15_000]);
    expect(t.out.lines.at(-1)).toBe(
      "steward page present: roles/steward/daily/2026-11-05.md after 3 attempt(s) (30s)",
    );
  });

  it("exits 1 with the named MISSING line when the 404 holds for the window", async () => {
    const t = base([404], ["--wait-s", "30", "--attempt-s", "15"]);
    expect(await t.run()).toBe(1);
    expect(t.calls).toHaveLength(2);
    // No sleep after the last attempt: the budget is already spent.
    expect(t.out.sleeps).toEqual([15_000]);
    expect(t.out.lines.at(-1)).toBe(
      "ERROR: MISSING roles/steward/daily/2026-11-05.md (slopkit/kit-memory answered 404) after 2 attempt(s) (15s)",
    );
  });

  it("stops on the first 401 and names the token and the memory project", async () => {
    const t = base([401], ["--wait-s", "1800", "--attempt-s", "15"]);
    expect(await t.run()).toBe(1);
    // One attempt, no sleep: the answer cannot change between attempts.
    expect(t.calls).toHaveLength(1);
    expect(t.out.sleeps).toEqual([]);
    const last = t.out.lines.at(-1)!;
    expect(last).toContain("CANNOT READ roles/steward/daily/2026-11-05.md");
    expect(last).toContain("answered 401");
    expect(last).toContain("GITLAB_TOKEN / GITLAB_GROUP_ACCESS_TOKEN");
    // A reader told to check a variable the job never sets learns nothing.
    expect(last).toContain("steward-page job sets GITLAB_TOKEN from GITLAB_GROUP_ACCESS_TOKEN");
    expect(last).toContain("slopkit/kit-memory");
    expect(last).toContain("api scope");
    // Never the MISSING sentence: the page was not shown to be absent.
    expect(last).not.toContain("MISSING");
  });

  it("stops on the first 403 just like the 401", async () => {
    const t = base([403], ["--wait-s", "1800", "--attempt-s", "15"]);
    expect(await t.run()).toBe(1);
    expect(t.calls).toHaveLength(1);
    expect(t.out.sleeps).toEqual([]);
    expect(t.out.lines.at(-1)).toContain("answered 403");
    expect(t.out.lines.at(-1)).toContain("GITLAB_TOKEN / GITLAB_GROUP_ACCESS_TOKEN");
    expect(t.out.lines.at(-1)).not.toContain("MISSING");
  });

  it("stops on a 400 and names the status without blaming the token", async () => {
    const t = base([400], ["--wait-s", "1800", "--attempt-s", "15"]);
    expect(await t.run()).toBe(1);
    expect(t.calls).toHaveLength(1);
    expect(t.out.sleeps).toEqual([]);
    const last = t.out.lines.at(-1)!;
    expect(last).toContain("answered 400");
    expect(last).toContain("a retry cannot change this answer");
    expect(last).not.toContain("GITLAB_TOKEN");
  });

  it("retries a 500 to the budget and reports COULD NOT READ, never MISSING", async () => {
    const t = base([500], ["--wait-s", "30", "--attempt-s", "15"]);
    expect(await t.run()).toBe(1);
    expect(t.calls).toHaveLength(2);
    expect(t.out.sleeps).toEqual([15_000]);
    expect(t.out.lines.at(-1)).toBe(
      "ERROR: COULD NOT READ roles/steward/daily/2026-11-05.md (500) after 2 attempt(s) (15s)",
    );
    expect(t.out.lines.at(-1)).not.toContain("MISSING");
  });

  it("retries a 429 like a 5xx: the server asked us to come back", async () => {
    const t = base([429], ["--wait-s", "30", "--attempt-s", "15"]);
    expect(await t.run()).toBe(1);
    expect(t.calls).toHaveLength(2);
    expect(t.out.sleeps).toEqual([15_000]);
    expect(t.out.lines.at(-1)).toContain("COULD NOT READ");
    expect(t.out.lines.at(-1)).toContain("(429)");
  });

  it("retries a network failure to the budget and never calls it missing", async () => {
    const t = base([new Error("ECONNRESET")], ["--wait-s", "30", "--attempt-s", "15"]);
    expect(await t.run()).toBe(1);
    expect(t.calls).toHaveLength(2);
    expect(t.out.sleeps).toEqual([15_000]);
    expect(t.out.lines.at(-1)).toBe(
      "ERROR: COULD NOT READ roles/steward/daily/2026-11-05.md (ECONNRESET) after 2 attempt(s) (15s)",
    );
    expect(t.out.lines.at(-1)).not.toContain("MISSING");
  });

  it("recovers when a transient failure clears inside the budget", async () => {
    const t = base([new Error("ECONNRESET"), 200], ["--wait-s", "30", "--attempt-s", "15"]);
    expect(await t.run()).toBe(0);
    expect(t.out.lines.at(-1)).toBe(
      "steward page present: roles/steward/daily/2026-11-05.md after 2 attempt(s) (15s)",
    );
  });

  it("rounds a fractional elapsed instead of truncating it", async () => {
    // One 14.6 s sleep reads "15s". Math.floor would say "14s", so a later
    // swap to truncation is a visible red rather than a silent change.
    const t = base([404, 200], ["--wait-s", "30", "--attempt-s", "15"], -400);
    expect(await t.run()).toBe(0);
    expect(t.out.lines.at(-1)).toBe(
      "steward page present: roles/steward/daily/2026-11-05.md after 2 attempt(s) (15s)",
    );
  });

  it("honours --date", async () => {
    const t = base([200], ["--date", "2026-11-04"]);
    expect(await t.run()).toBe(0);
    expect(t.calls[0]).toContain("roles%2Fsteward%2Fdaily%2F2026-11-04.md");
  });

  it("exits 2 on a bad flag or a missing date value", async () => {
    expect(await base([200], ["--nope"]).run()).toBe(2);
    expect(await base([200], ["--date"]).run()).toBe(2);
    expect(await base([200], ["--date", "5/11/2026"]).run()).toBe(2);
    expect(await base([200], ["--wait-s", "0"]).run()).toBe(2);
    expect(await base([200], ["--attempt-s", "soon"]).run()).toBe(2);
  });

  it("takes the API base the rule resolved, not a host", () => {
    expect(
      pageUrl("https://gitlab.example/api/v4", pagePath("2026-11-05")),
    ).toBe(
      "https://gitlab.example/api/v4/projects/slopkit%2Fkit-memory/repository/files/roles%2Fsteward%2Fdaily%2F2026-11-05.md/raw?ref=main",
    );
  });

  it("calls the pipeline instance when CI_API_V4_URL and GITLAB_HOST disagree", async () => {
    const { fetchImpl, calls } = stubFetch([200]);
    const out = capture();
    const code = await run({
      args: [],
      env: {
        GITLAB_TOKEN: "t",
        GITLAB_HOST: "session.example",
        CI_API_V4_URL: "https://pipeline.example/api/v4",
      },
      fetchImpl,
      sleep: out.sleep,
      log: out.log,
      logError: out.logError,
      now: out.now,
    });
    expect(code).toBe(0);
    expect(calls[0]).toBe(
      "https://pipeline.example/api/v4/projects/slopkit%2Fkit-memory/repository/files/roles%2Fsteward%2Fdaily%2F2026-11-05.md/raw?ref=main",
    );
  });

  it("reaches a foreign instance when the job sets only CI_API_V4_URL", async () => {
    const { fetchImpl, calls } = stubFetch([200]);
    const out = capture();
    const code = await run({
      args: [],
      env: {
        GITLAB_TOKEN: "t",
        CI_API_V4_URL: "https://child.example/api/v4/",
      },
      fetchImpl,
      sleep: out.sleep,
      log: out.log,
      logError: out.logError,
      now: out.now,
    });
    expect(code).toBe(0);
    expect(calls[0]?.startsWith("https://child.example/api/v4/projects/"))
      .toBe(true);
  });
});

describe("stewardMemoryProject", () => {
  it("is the wiki the steward's sessions write to", () => {
    expect(stewardMemoryProject({})).toBe("slopkit/kit-memory");
    expect(stewardMemoryProject({ KIT_MEMORY_LAYER_GROUPS: "slopkit" })).toBe(
      "slopkit/kit-memory-flat-wiki",
    );
    expect(
      stewardMemoryProject({ CI_PROJECT_NAMESPACE: "team", KIT_MEMORY_LAYER_GROUPS: "team" }),
    ).toBe("team/kit-memory-flat-wiki");
  });

  it("asks the flat-wiki project for the page on the layer", async () => {
    const { fetchImpl, calls } = stubFetch([200]);
    const out = capture();
    const code = await run({
      args: [],
      env: {
        GITLAB_TOKEN: "t",
        CI_API_V4_URL: "https://pipeline.example/api/v4",
        KIT_MEMORY_LAYER_GROUPS: "slopkit",
      },
      fetchImpl,
      sleep: out.sleep,
      log: out.log,
      logError: out.logError,
      now: out.now,
    });
    expect(code).toBe(0);
    expect(calls[0]).toBe(
      "https://pipeline.example/api/v4/projects/slopkit%2Fkit-memory-flat-wiki/repository/files/roles%2Fsteward%2Fdaily%2F2026-11-05.md/raw?ref=main",
    );
  });
});
