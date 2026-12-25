import { describe, expect, it } from "vitest";
import { type Gh, memoryInit, parseArgs } from "./memory-init.ts";

const ok = (stdout: unknown = "") => ({
  code: 0,
  stdout: typeof stdout === "string" ? stdout : JSON.stringify(stdout),
  stderr: "",
});
const fail = (stderr = "HTTP 404") => ({ code: 1, stdout: "", stderr });

/** A fake gh answering by the joined argv's prefix; records every call. */
function fakeGh(answers: Array<[string, ReturnType<typeof ok>]>): Gh & { calls: string[] } {
  const calls: string[] = [];
  const gh = ((args: string[]) => {
    const line = args.join(" ");
    calls.push(line);
    const hit = answers.find(([prefix]) => line.startsWith(prefix));
    return Promise.resolve(hit ? hit[1] : fail(`unexpected: ${line}`));
  }) as Gh & { calls: string[] };
  gh.calls = calls;
  return gh;
}

const quiet = () => {};

describe("memoryInit", () => {
  it("creates the repo in an org whose App covers every repository", async () => {
    const gh = fakeGh([
      ["auth status", ok()],
      ["api users/acme", ok({ type: "Organization" })],
      ["api repos/acme/agency-memory --silent", fail()],
      ["repo create acme/agency-memory --private --add-readme", ok()],
      ["api orgs/acme/installations", ok({
        installations: [{ id: 9, app_slug: "slopkit", repository_selection: "all" }],
      })],
    ]);
    expect(await memoryInit({ owner: "acme", gh, log: quiet })).toEqual({
      repo: "acme/agency-memory",
      created: true,
      access: "all",
    });
  });

  it("shares an existing repo with an App on selected repositories", async () => {
    const gh = fakeGh([
      ["auth status", ok()],
      ["api users/acme", ok({ type: "Organization" })],
      ["api repos/acme/agency-memory --silent", ok()],
      ["api orgs/acme/installations", ok({
        installations: [{ id: 9, app_slug: "slopkit", repository_selection: "selected" }],
      })],
      ["api repos/acme/agency-memory", ok({ id: 42 })],
      ["api user/installations/9/repositories --paginate", ok("1\n2\n")],
      ["api --method PUT user/installations/9/repositories/42", ok()],
    ]);
    const result = await memoryInit({ owner: "acme", gh, log: quiet });
    expect(result).toEqual({ repo: "acme/agency-memory", created: false, access: "added" });
    expect(gh.calls.some((c) => c.startsWith("repo create"))).toBe(false);
  });

  it("points at the settings page when gh cannot read the installation", async () => {
    const gh = fakeGh([
      ["auth status", ok()],
      ["api users/acme", ok({ type: "Organization" })],
      ["api repos/acme/agency-memory --silent", ok()],
      ["api orgs/acme/installations", fail("HTTP 403: needs admin:read:org")],
    ]);
    const lines: string[] = [];
    const result = await memoryInit({ owner: "acme", gh, log: (l) => lines.push(l) });
    expect(result).toMatchObject({
      access: "manual",
      settingsUrl: "https://github.com/organizations/acme/settings/installations",
    });
    expect(lines.at(-1)).toContain("gh auth refresh -s admin:org");
    expect(lines.at(-1)).toContain("add acme/agency-memory to the slopkit App");
  });

  it("uses the account's own installations for a personal account", async () => {
    const gh = fakeGh([
      ["auth status", ok()],
      ["api users/wito", ok({ type: "User" })],
      ["api repos/wito/agency-memory --silent", fail()],
      ["repo create wito/agency-memory", ok()],
      ["api user/installations", ok({
        installations: [{ id: 3, app_slug: "other", repository_selection: "all" }],
      })],
    ]);
    const result = await memoryInit({ owner: "wito", app: "other", gh, log: quiet });
    expect(result.access).toBe("all");
  });

  it("refuses without a gh sign-in", async () => {
    const gh = fakeGh([["auth status", fail("not logged in")]]);
    await expect(memoryInit({ owner: "acme", gh, log: quiet })).rejects.toThrow("gh auth login");
  });

  it("reports a failed create", async () => {
    const gh = fakeGh([
      ["auth status", ok()],
      ["api users/acme", ok({ type: "Organization" })],
      ["api repos/acme/agency-memory --silent", fail()],
      ["repo create", fail("GraphQL: acme cannot create repositories")],
    ]);
    await expect(memoryInit({ owner: "acme", gh, log: quiet })).rejects.toThrow(
      "could not create acme/agency-memory: GraphQL: acme cannot create repositories",
    );
  });
});

describe("parseArgs", () => {
  it("takes one owner and an optional App slug", () => {
    expect(parseArgs(["acme"])).toEqual({ owner: "acme" });
    expect(parseArgs(["acme", "--app", "kit"])).toEqual({ owner: "acme", app: "kit" });
    expect(parseArgs([])).toBeNull();
    expect(parseArgs(["a", "b"])).toBeNull();
    expect(parseArgs(["acme", "--app"])).toBeNull();
  });
});
