/**
 * The check `docs/checks.md` names for the GitLab request shape.
 *
 * A CI helper talks to GitLab through `src/gitlab/http.ts`: the credential, the
 * auth header, the named timeout, a request that names its failure and the page
 * walk. The failure this guards against is the one a review cannot see — a new
 * `scripts/` helper that copies a neighbour's header and timeout instead of
 * importing the shape. That copy is what drifted before (see
 * `scripts/cleanup-access.ts`), and it drifts silently because both copies keep
 * working until one rule changes.
 *
 * The rules are read off the helper sources, so adding a file needs no test
 * change: every `scripts/*.ts` outside a test is checked.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * This test lives in the directory it reads, so the check follows the file
 * rather than the working directory: a run from anywhere else would otherwise
 * read nothing and pass forever.
 */
const SCRIPTS = import.meta.dirname;

/**
 * The one helper that may name its own budget, and why: it probes the package
 * registry for a publish, not GitLab, and 15 seconds is that probe's answer
 * rather than the request shape's.
 */
const OWN_TIMEOUT = new Set(["assert-publish-freshness.ts"]);

/** Source with comment bodies removed, so prose cannot fail the check. */
function code(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/([^:])\/\/.*$/gm, "$1");
}

/** Every helper under `scripts/`, test files excluded. */
function helpers(): Array<{ name: string; code: string }> {
  return readdirSync(SCRIPTS)
    .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
    .map((name) => ({
      name,
      code: code(readFileSync(join(SCRIPTS, name), "utf8")),
    }));
}

/** `file: matched line` for every helper that matches, so a red names it. */
function matches(pattern: RegExp): string[] {
  return helpers().flatMap(({ name, code: body }) =>
    body.split("\n")
      .filter((line) => pattern.test(line))
      .map((line) => `${name}: ${line.trim()}`)
  );
}

describe("a CI helper imports the GitLab request shape", () => {
  it("reads the helpers, so an empty directory cannot pass", () => {
    // A guard that checks nothing is worse than no guard: it reports green
    // while the copy it exists to catch lands.
    expect(helpers().length).toBeGreaterThan(20);
    expect(helpers().map((h) => h.name)).toContain("cleanup-group.ts");
  });

  it("builds no auth header of its own", () => {
    // `gitlabHeaders` knows both schemes; a helper that spells either one has
    // copied the rule it was meant to import.
    expect(
      matches(/PRIVATE-TOKEN|Authorization:\s*`?Bearer/),
    ).toEqual([]);
  });

  it("declares no request timeout of its own", () => {
    const ownTimeout = matches(/AbortSignal\.timeout\(/)
      .filter((hit) => !OWN_TIMEOUT.has(hit.slice(0, hit.indexOf(":"))));
    expect(ownTimeout).toEqual([]);
  });

  it("walks no listing of its own", () => {
    // Reading the cursor header or writing the page parameter is the signature
    // of a private walk. The shared one ends on a short batch, a served
    // `x-per-page` and a usable cursor; a copy ends wherever it was written to,
    // which is how two jobs listing the same group disagreed before.
    expect(matches(/x-next-page|page=\$\{/)).toEqual([]);
  });

  it("ranks no credential variables of its own", () => {
    // An override the helper owns (`KIT_ADMIN_TOKEN`, `GITLAB_CLEANUP_TOKEN`)
    // is a list of names, not a `||` chain: the chain is the rule.
    expect(matches(/GITLAB_TOKEN\s*\|\||GITLAB_GROUP_ACCESS_TOKEN\s*\|\|/))
      .toEqual([]);
  });

  it("names the module a new helper imports, at every level it needs", async () => {
    // The doc row points here; if a level is renamed, the row and the helpers
    // should disagree loudly rather than the shape quietly losing a caller.
    const http = await import("../src/gitlab/http.ts");
    expect(typeof http.gitlabFetch).toBe("function");
    expect(typeof http.gitlabRequest).toBe("function");
    expect(typeof http.gitlabPages).toBe("function");
    expect(http.GITLAB_REQUEST_TIMEOUT_MS).toBe(30_000);
  });
});
