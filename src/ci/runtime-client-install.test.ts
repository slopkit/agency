import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("kit_node runtime-client install", () => {
  const agentic = readFileSync("templates/gitlab-ci/agentic.yml", "utf8");
  const beforeScript = agentic.slice(
    agentic.indexOf(".kit_node:"),
    agentic.indexOf("cache:"),
  );

  it("names @slopkit/runtime-client in every npm install, not just the agency dep", () => {
    // A restored cache holding the same agency commit makes npm skip the git
    // checkout's subtree, so the transitive @slopkit/runtime-client never lands
    // and the guardian/steward/operator CLIs fail to import it. It has to be an
    // explicit install argument so a stale cache cannot strand the daily jobs.
    const installs = beforeScript
      .split("\n")
      .map((line) => line.trim())
      .filter(
        (line) =>
          (line.startsWith("npm install") || line === "npm ci") &&
          !line.startsWith("#"),
      );
    expect(installs.length).toBeGreaterThan(0);
    const sdk = beforeScript.indexOf(
      '@slopkit/runtime-client@^0.5.1',
    );
    expect(sdk).toBeGreaterThanOrEqual(0);
    for (const line of installs) {
      if (line.trim() === "npm ci") continue;
      expect(line, line).toContain('"$SDK"');
    }
  });

  it("installs the SDK inside the copied agency tree for child projects", () => {
    // slopkit/rig exposes a workspace package named @slopkit/runtime-client
    // whose dist is not built. Resolving from the child's node_modules picks
    // that workspace, and the CLI dies with ERR_MODULE_NOT_FOUND. The copied
    // agency tree needs its own install.
    expect(beforeScript).toContain(
      '( cd "$KIT_AGENCY_ROOT" && npm install --no-save "$SDK"',
    );
    expect(beforeScript).toContain(
      "could not install @slopkit/runtime-client in the copied agency tree",
    );
  });

  it("keeps the token out of the npm install arguments", () => {
    // The job runs on shared shell runners, where `ps` shows every argument,
    // and npm records the URL in node_modules/.package-lock.json, which is
    // cached. git reads the token from the environment instead.
    for (const line of beforeScript.split("\n")) {
      expect(line).not.toMatch(/https?:\/\/[^\s"']*TOKEN[^\s"']*@/);
    }
    expect(beforeScript).toContain(
      'npm install "git+${kit_agency_git}#${KIT_AGENCY_REF}"',
    );
    expect(beforeScript).toContain('"password=$GITLAB_TOKEN"');
  });
});
