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
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * This test lives in the directory it reads, so the check follows the file
 * rather than the working directory: a run from anywhere else would otherwise
 * read nothing and pass forever.
 */
const SCRIPTS = import.meta.dirname;

/**
 * The helpers that may name their own budget, and why: they probe the package
 * registry for a publish, not GitLab, and 15 seconds is that probe's answer
 * rather than the request shape's.
 */
const OWN_TIMEOUT = new Set([
  "assert-publish-freshness.ts",
  "fleet-inventory.ts",
]);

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

/**
 * The package's own GitLab home, which had drifted behind the scan above: ten
 * of `client.ts`'s methods built their own request while every rule here read
 * `scripts/` only. `http.ts` is the shape itself, and a `*.test.ts` injects
 * `fetch` as a fixture, so neither is a call site.
 */
const GITLAB = join(SCRIPTS, "..", "src", "gitlab");

/** Every source under `src/gitlab/` that should call the shape, not copy it. */
function packageCallers(): Array<{ name: string; code: string }> {
  return readdirSync(GITLAB)
    .filter((name) =>
      name.endsWith(".ts") && !name.endsWith(".test.ts") && name !== "http.ts"
    )
    .map((name) => ({
      name,
      code: code(readFileSync(join(GITLAB, name), "utf8")),
    }));
}

/**
 * The relay's GitLab callers: the modules a wake runs through and the console
 * beside them. They were outside every rule here, and the two on the dispatch
 * path — the pipeline trigger and the previous-note read — carried the auth
 * header, a hand-built path and no timeout, so a stalled GitLab could hang a
 * wake the client had just stopped hanging.
 *
 * The rules below name the shape's tells rather than "a GitLab call": an auth
 * header it builds, a `/api/v4` it spells, and a path that starts at an
 * endpoint it resolved. The console's OAuth exchange keeps its form post to
 * `/oauth/token` and its `/oauth/authorize` link, which are not REST calls and
 * carry neither tell; its `/user` read goes through the shape like the rest.
 */
const RELAY_DIRS = [
  join(SCRIPTS, "..", "src", "relay"),
  join(SCRIPTS, "..", "relay"),
  join(SCRIPTS, "..", "relay", "console"),
];

/**
 * The one relay file that may name a credential header in code: it redacts
 * tokens out of log text (`\b(PRIVATE-TOKEN|Authorization)\s*:`), so it spells
 * the header to remove it rather than to send it.
 */
const RELAY_HEADER_REDACTORS = new Set(["src/relay/wake-markers.ts"]);

/** Every relay source that could reach GitLab, path-labelled for a red. */
function relayCallers(): Array<{ name: string; code: string }> {
  return RELAY_DIRS.flatMap((dir) =>
    readdirSync(dir)
      .filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
      .map((name) => ({
        name: relative(join(SCRIPTS, ".."), join(dir, name)),
        code: code(readFileSync(join(dir, name), "utf8")),
      }))
  );
}

/** `file: matched line` for every source that matches, so a red names it. */
function matchesIn(
  sources: Array<{ name: string; code: string }>,
  pattern: RegExp,
): string[] {
  return sources.flatMap(({ name, code: body }) =>
    body.split("\n")
      .filter((line) => pattern.test(line))
      .map((line) => `${name}: ${line.trim()}`)
  );
}

/** `matchesIn` over the CI helpers, the first home. */
function matches(pattern: RegExp): string[] {
  return matchesIn(helpers(), pattern);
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

describe("the package's GitLab client imports the request shape", () => {
  it("reads the client sources, so an empty directory cannot pass", () => {
    expect(packageCallers().length).toBeGreaterThan(5);
    expect(packageCallers().map((file) => file.name)).toContain("client.ts");
  });

  it("builds no auth header of its own", () => {
    // `gitlabHeaders` owns both schemes; a client that spells either one has
    // copied the rule it was meant to call.
    expect(matchesIn(packageCallers(), /PRIVATE-TOKEN|Authorization:\s*`?Bearer/))
      .toEqual([]);
  });

  it("declares no request timeout of its own", () => {
    expect(matchesIn(packageCallers(), /AbortSignal\.timeout\(/)).toEqual([]);
  });

  it("encodes no request body of its own", () => {
    // The shape decides when a body is JSON and sets its content type; a
    // hand-encoded body arrives without that decision.
    expect(matchesIn(packageCallers(), /JSON\.stringify\(/)).toEqual([]);
  });

  it("starts no request path at the config's API URL", () => {
    // A path fed straight to `fetch` is the whole old shape in one line.
    expect(matchesIn(packageCallers(), /\$\{[^}]*\bapiUrl\b\}/)).toEqual([]);
  });

  it("calls no fetch of its own", () => {
    // `this.fetchFn(` is the call; the constructor and `call()` pass the same
    // value along without invoking it.
    expect(matchesIn(packageCallers(), /this\.fetchFn\(/)).toEqual([]);
  });
});

/**
 * A local `{ apiUrl, token, fetchFn }` type is the resolved call under another
 * name: `GitLabApiCall` is the one home, and a copy drifts the moment the
 * shape gains a field. The report copies and the schedule reconcile all passed
 * every rule above because each imported the request functions and only the
 * type was local.
 */
describe("the resolved GitLab call shape has one declaration", () => {
  it("reads the sources, so an empty scan cannot pass", () => {
    expect(helpers().length).toBeGreaterThan(20);
    expect(packageCallers().length).toBeGreaterThan(5);
    expect(relayCallers().length).toBeGreaterThan(20);
  });

  it("declares no type with just apiUrl, token and fetchFn", () => {
    const ownShape = [...helpers(), ...packageCallers(), ...relayCallers()]
      .flatMap(({ name, code: body }) =>
        [...body.matchAll(/(?:type\s+\w+\s*=\s*|interface\s+\w+\s*)\{([^}]*)\}/g)]
          .map((match) => match[1])
          .filter((block) => {
            const fields = new Set(
              [...block.matchAll(/(\w+)\??\s*:/g)].map((field) => field[1]),
            );
            return fields.size === 3 && fields.has("apiUrl") &&
              fields.has("token") && fields.has("fetchFn");
          })
          .map(() => name)
      );
    expect(ownShape).toEqual([]);
  });
});

describe("the relay's GitLab callers import the request shape", () => {
  it("reads the relay sources, so an empty read cannot pass", () => {
    const names = relayCallers().map((file) => file.name);
    expect(names.length).toBeGreaterThan(20);
    expect(names).toContain("relay/server.ts");
    expect(names).toContain("src/relay/clone.ts");
    expect(names).toContain("relay/console/live.ts");
  });

  it("builds no auth header of its own", () => {
    // `gitlabHeaders` is the shape's header, and the other two readers refuse
    // the literal spellings. This rule grepped only the helper name until a
    // probe found the gap: a hand-built `{ "PRIVATE-TOKEN": token }` map in
    // `relay/console/oauth.ts` left it green. Case-insensitive because the
    // console spelled its bearer one `authorization:`.
    const ownHeader = matchesIn(
      relayCallers(),
      /gitlabHeaders\(|PRIVATE-TOKEN|Authorization:\s*`?Bearer/i,
    ).filter((hit) => !RELAY_HEADER_REDACTORS.has(hit.slice(0, hit.indexOf(":"))));
    expect(ownHeader).toEqual([]);
  });

  it("spells no `/api/v4` of its own", () => {
    // The segment belongs to the shape, and `gitlabApiUrlForBase` derives it
    // for a caller holding a base URL. After the console's `/user` read was
    // converted, no relay source needs it: `/oauth/token` and
    // `/oauth/authorize` never carry it.
    expect(matchesIn(relayCallers(), /\/api\/v4/)).toEqual([]);
  });

  it("starts no request path at the endpoint it resolved", () => {
    // The endpoint is `env.ts`'s product; a template that splices it into a
    // `fetch` URL is the old shape in one line. `gitlabApiUrlForBase` exists so
    // a caller holding a base URL does not respell `/api/v4` to avoid this.
    expect(
      matchesIn(
        relayCallers(),
        /\$\{[^}]*\b(?:apiUrl|gitlabApiUrl|gitlabBaseUrl|gitlabApiUrlForBase)\b/,
      ),
    ).toEqual([]);
  });
});
