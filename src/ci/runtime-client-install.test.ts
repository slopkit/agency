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
      '@slopkit/runtime-client@^0.4.2',
    );
    expect(sdk).toBeGreaterThanOrEqual(0);
    for (const line of installs) {
      if (line.trim() === "npm ci") continue;
      expect(line, line).toContain('"$SDK"');
    }
  });
});
