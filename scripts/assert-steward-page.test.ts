import { describe, expect, it } from "vitest";
import { pagePath, pageUrl, run } from "./assert-steward-page.ts";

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

  it("names a network failure instead of pretending it was a 404", async () => {
    const t = base([new Error("ECONNRESET")], ["--wait-s", "15"]);
    expect(await t.run()).toBe(1);
    expect(t.out.lines.at(-1)).toBe(
      "ERROR: MISSING roles/steward/daily/2026-11-05.md (slopkit/kit-memory answered ECONNRESET) after 1 attempt(s) (0s)",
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

  it("reads the memory project from one place", () => {
    expect(pageUrl("gitlab.example", pagePath("2026-11-05"))).toBe(
      "https://gitlab.example/api/v4/projects/slopkit%2Fkit-memory/repository/files/roles%2Fsteward%2Fdaily%2F2026-11-05.md/raw?ref=main",
    );
  });
});
