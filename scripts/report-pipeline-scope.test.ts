import { describe, expect, it } from "vitest";
import {
  main,
  matchesAnyGlob,
  matchesGlob,
  parseCodeChangeGlobs,
  renderScope,
} from "./report-pipeline-scope.ts";

const TO = "16644a1b2c3d4e5f60718293a4b5c6d7e8f90123";
const BEFORE = "7289f5b7c1d2e3f405162738495a6b7c8d9e0f11";
const BASE = "0102030405060708090a0b0c0d0e0f1011121314";

/**
 * The `&code_changes` anchor and its neighbours, as `.gitlab-ci.yml` holds it:
 * the `- if:` of the next rule and the rule body after it must not be read as
 * globs.
 */
const CI_YAML = `
test-node:
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
      changes: &code_changes
        - src/**/*
        - relay/**/*
        - scripts/**/*
        - package.json
        - "*.md"
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
      changes: *code_changes
`;

const REAL_GLOBS = [
  "src/**/*",
  "relay/**/*",
  "scripts/**/*",
  "package.json",
  "*.md",
];

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

type StubOptions = {
  paths?: string[];
  compareStatus?: number;
  mergeBase?: string;
  mergeBaseStatus?: number;
  root?: string;
};

/** Compare answers `paths`; merge-base answers `mergeBase`. Calls are recorded. */
function stubFetch(options: StubOptions = {}) {
  const calls: string[] = [];
  const fetchImpl = async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("/repository/merge_base")) {
      const status = options.mergeBaseStatus ?? 200;
      return status === 200
        ? json({ id: options.mergeBase ?? BASE })
        : new Response("", { status });
    }
    if (url.includes("/repository/compare")) {
      const status = options.compareStatus ?? 200;
      return status === 200
        ? json({
          diffs: (options.paths ?? []).map((path) => ({
            new_path: path,
            old_path: path,
          })),
        })
        : new Response("", { status });
    }
    return new Response("not found", { status: 404 });
  };
  return { fetchImpl, calls };
}

function capture() {
  const lines: string[] = [];
  return {
    log: (...a: unknown[]) => lines.push(a.join(" ")),
    logError: (...a: unknown[]) => lines.push(a.join(" ")),
    lines,
  };
}

/** `main` with a real `.gitlab-ci.yml` carved out of the checkout. */
async function run(
  options: StubOptions & { env?: Record<string, string>; root?: string } = {},
) {
  const { fetchImpl, calls } = stubFetch(options);
  const { log, logError, lines } = capture();
  const code = await main({
    env: {
      GITLAB_TOKEN: "t",
      GITLAB_PROJECT_ID: "102",
      CI_COMMIT_SHA: TO,
      CI_COMMIT_BEFORE_SHA: BEFORE,
      CI_DEFAULT_BRANCH: "main",
      CI_PIPELINE_SOURCE: "push",
      ...options.env,
    },
    fetchImpl,
    root: options.root ?? new URL("..", import.meta.url).pathname,
    log,
    logError,
  });
  return { code, lines, calls };
}

describe("report-pipeline-scope", () => {
  it("prints integration=expected for a diff that touches code", async () => {
    const { code, lines } = await run({ paths: ["src/tools/new.ts", "docs/x.md"] });
    expect(code).toBe(0);
    expect(lines).toEqual([
      "scope: source=push from=7289f5b7 to=16644a1b files=2 code_paths=1 integration=expected",
    ]);
  });

  it("names the skip, and its evidence, for a docs-only diff", async () => {
    const { code, lines } = await run({ paths: ["docs/x.md"] });
    expect(code).toBe(0);
    expect(lines).toEqual([
      "scope: source=push from=7289f5b7 to=16644a1b files=1 code_paths=0" +
      " integration=skipped (no code_changes path in 1 file)",
    ]);
  });

  it("still prints one line when the compare is refused", async () => {
    const { code, lines } = await run({ compareStatus: 403 });
    expect(code).toBe(0);
    expect(lines).toEqual([
      "scope: source=push from=7289f5b7 to=16644a1b files=0 code_paths=0" +
      " integration=unknown (compare failed: 403)",
    ]);
  });

  it("uses the merge base when the before-sha is all zeroes", async () => {
    const zeros = "0".repeat(40);
    const { code, lines, calls } = await run({
      env: { CI_COMMIT_BEFORE_SHA: zeros },
      paths: ["src/index.ts"],
    });
    expect(code).toBe(0);
    expect(calls.filter((c) => c.includes("/repository/merge_base"))).toHaveLength(1);
    expect(calls.find((c) => c.includes("/repository/compare")))
      .toContain(`from=${BASE}`);
    expect(lines[0]).toContain("from=01020304");
  });

  it("prints an unknown line when the merge base cannot be read", async () => {
    const { code, lines } = await run({
      env: { CI_COMMIT_BEFORE_SHA: "0".repeat(40) },
      mergeBaseStatus: 503,
    });
    expect(code).toBe(0);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("integration=unknown (compare failed:");
    expect(lines[0]).toContain("503");
  });

  it("says anchor not found instead of guessing", async () => {
    const { code, lines } = await run({
      paths: ["src/index.ts"],
      root: `${import.meta.dirname}/__nonexistent__`,
    });
    expect(code).toBe(0);
    expect(lines).toEqual([
      "scope: source=push from=7289f5b7 to=16644a1b files=1 code_paths=0" +
      " integration=unknown (anchor not found)",
    ]);
  });

  it("prints no line and stays green without a token or project", async () => {
    const cases: Array<Record<string, string>> = [
      { GITLAB_TOKEN: "" },
      { GITLAB_PROJECT_ID: "" },
    ];
    for (const env of cases) {
      const { code, lines, calls } = await run({ env });
      expect(code).toBe(0);
      expect(lines).toHaveLength(1);
      expect(lines[0]).toContain("no line");
      expect(calls).toEqual([]);
    }
  });
});

describe("which instance the report asks", () => {
  it("calls the pipeline instance when CI_API_V4_URL and GITLAB_HOST disagree", async () => {
    const { code, calls } = await run({
      paths: ["src/index.ts"],
      env: {
        GITLAB_HOST: "session.example",
        CI_API_V4_URL: "https://pipeline.example/api/v4",
      },
    });
    expect(code).toBe(0);
    // The line the report prints describes the instance this run touched.
    expect(new URL(calls[0]).origin).toBe("https://pipeline.example");
  });

  it("reaches a foreign instance when the job sets only CI_API_V4_URL", async () => {
    const { code, calls } = await run({
      paths: ["src/index.ts"],
      env: { CI_API_V4_URL: "https://child.example/api/v4/" },
    });
    expect(code).toBe(0);
    expect(new URL(calls[0]).origin).toBe("https://child.example");
  });
});

describe("renderScope", () => {
  it("shortens both shas to eight characters", () => {
    expect(
      renderScope({
        source: "web",
        from: BEFORE,
        to: TO,
        files: 0,
        codePaths: 0,
        integration: "expected",
      }),
    ).toBe(
      "scope: source=web from=7289f5b7 to=16644a1b files=0 code_paths=0" +
        " integration=expected",
    );
  });
});

describe("parseCodeChangeGlobs", () => {
  it("returns the anchor's globs and stops at the next rule", () => {
    expect(parseCodeChangeGlobs(CI_YAML)).toEqual(REAL_GLOBS);
  });

  it("reads the real .gitlab-ci.yml anchor", async () => {
    const { readFile } = await import("node:fs/promises");
    const yaml = await readFile(
      new URL("../.gitlab-ci.yml", import.meta.url),
      "utf8",
    );
    const globs = parseCodeChangeGlobs(yaml);
    expect(globs).not.toBeNull();
    expect(globs).toContain("src/**/*");
    expect(globs).toContain(".gitlab-ci.yml");
    // The `- if:` after the anchor is a rule, not a glob.
    expect(globs?.some((g) => g.includes("$CI_PIPELINE_SOURCE"))).toBe(false);
  });

  it("does not read the sequence opener or the next rule as globs", () => {
    expect(
      parseCodeChangeGlobs(
        "  changes: &code_changes  # what runs the expensive half\n" +
          "    - src/**/*   # code\n" +
          "    - '*.md'\n" +
          "    - if: $A\n",
      ),
    ).toEqual(["src/**/*", "*.md"]);
  });

  it("returns null when there is no anchor or no globs under it", () => {
    expect(parseCodeChangeGlobs("test-node:\n  rules: []\n")).toBeNull();
    // No sequence: the next line is a rule, not a glob.
    expect(parseCodeChangeGlobs("changes: &code_changes\n- if: $A\n")).toBeNull();
    expect(parseCodeChangeGlobs("changes: &code_changes\n  - if: $A\n")).toBeNull();
  });
});

describe("glob matching", () => {
  it("matches the four shapes the anchor contains", () => {
    const cases: Array<[string, string, boolean]> = [
      // `**/` may match zero segments, and `**` crosses them.
      ["src/index.ts", "src/**/*", true],
      ["src/a/b.ts", "src/**/*", true],
      ["src/tools/core/x.ts", "src/**/*", true],
      ["docs/a/b.md", "docs/**/*", true],
      // `*.md` stays inside one segment.
      ["*.md", "*.md", true],
      ["docs/a.md", "*.md", false],
      ["package.json", "package.json", true],
      // Anchored at the root: a same-named file in a subdirectory is not it.
      ["docs/package.json", "package.json", false],
      [".gitlab-ci.yml", ".gitlab-ci.yml", true],
      // GitLab's `changes:` matches dot names (`FNM_DOTMATCH`), so a `*` or
      // `**` segment covers them too; `templates/**/*` is what runs the
      // integration job on a push that only touches a child's dotfiles.
      ["templates/child/.gitlab-ci.yml", "templates/**/*", true],
      ["templates/child/.slopkit/config.ts", "templates/**/*", true],
      ["project-template/.gitlab-ci.yml", "project-template/**/*", true],
      ["project-template/.gitignore", "project-template/**/*", true],
      [".foo.md", "*.md", true],
      ["src/index.ts", "relay/**/*", false],
      ["relay/src/index.ts", "relay/**/*", true],
    ];
    for (const [path, glob, expected] of cases) {
      expect([path, glob, matchesGlob(path, glob)]).toEqual([path, glob, expected]);
    }
  });

  it("keeps a dot literal and `?` inside one segment", () => {
    expect(matchesGlob("a.b", "a.b")).toBe(true);
    expect(matchesGlob("axb", "a.b")).toBe(false);
    expect(matchesGlob("ab", "a?")).toBe(true);
    expect(matchesGlob("a/b", "a?")).toBe(false);
  });

  it("keeps Node's glob syntax beyond the anchor's shapes", () => {
    expect(matchesGlob("a1", "a[0-9]")).toBe(true);
    expect(matchesGlob("a10", "a[0-9]")).toBe(false);
    expect(matchesGlob("foo.ts", "*.{ts,js}")).toBe(true);
    expect(matchesGlob("foo.py", "*.{ts,js}")).toBe(false);
  });

  it("counts one path as a code path when any glob matches", () => {
    expect(matchesAnyGlob("src/x.ts", REAL_GLOBS)).toBe(true);
    expect(matchesAnyGlob("docs/x.md", REAL_GLOBS)).toBe(false);
  });
});

describe("the credential the report carries", () => {
  it("resolves it per run through the shared rule, so two runs can differ", async () => {
    const seen: string[] = [];
    const fetchImpl = async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      seen.push(headers["PRIVATE-TOKEN"] ?? "");
      return json({ diffs: [] });
    };
    const base = {
      GITLAB_PROJECT_ID: "102",
      CI_COMMIT_SHA: TO,
      CI_COMMIT_BEFORE_SHA: BEFORE,
      CI_PIPELINE_SOURCE: "push",
    };
    const runWith = (token: Record<string, string>) =>
      main({
        env: { ...base, ...token },
        fetchImpl,
        root: new URL("..", import.meta.url).pathname,
        log: () => {},
        logError: () => {},
      });

    // `GITLAB_TOKEN` first, then the group fallback: one rule, two answers.
    await runWith({ GITLAB_TOKEN: "first-token" });
    await runWith({ GITLAB_GROUP_ACCESS_TOKEN: "second-token" });

    expect(seen).toEqual(["first-token", "second-token"]);
  });
});
