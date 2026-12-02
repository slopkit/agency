import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("package exports", () => {
  const pkg = JSON.parse(readFileSync("package.json", "utf8")) as {
    dependencies: Record<string, string>;
    peerDependencies: Record<string, string>;
    exports: Record<string, string>;
  };

  it("exports Flue agent and toolkit subpaths", () => {
    expect(pkg.exports["./agents/scaffolder"]).toBe("./src/agents/scaffolder.ts");
    expect(pkg.exports["./agents/planner"]).toBe("./src/agents/planner.ts");
    expect(pkg.exports["./agents/developer"]).toBe("./src/agents/developer.ts");
    expect(pkg.exports["./agents/reviewer"]).toBe("./src/agents/reviewer.ts");
    expect(pkg.exports["./agents/tester"]).toBe("./src/agents/tester.ts");
    expect(pkg.exports["./agents/documenter"]).toBe(
      "./src/agents/documenter.ts",
    );
    expect(pkg.exports["./agents/guardian"]).toBe("./src/agents/guardian.ts");
    expect(pkg.exports["./agents/janitor"]).toBe("./src/agents/janitor.ts");
    expect(pkg.exports["./runtime"]).toBe("./src/agents/shared.ts");
    expect(pkg.exports["./tools"]).toBe("./src/tools/create-tools.ts");
    expect(pkg.exports["./gitlab"]).toBe("./src/gitlab/client.ts");
    expect(pkg.exports["./memory"]).toBe("./src/memory/tools.ts");
    expect(pkg.exports["./config"]).toBe("./src/config/load.ts");
    expect(pkg.exports["./flue-config"]).toBe("./flue.config.ts");
    expect(pkg.exports["./db"]).toBe("./db.ts");
    expect(pkg.exports["./skills/*"]).toBe("./src/skills/*/SKILL.md");
    expect(pkg.exports["./skills/*/SKILL.md"]).toBe("./src/skills/*/SKILL.md");
  });

  it("declares Flue packages as peers supplied by the Flue layer", () => {
    for (const name of ["@flue/cli", "@flue/postgres", "@flue/runtime"]) {
      expect(pkg.dependencies[name]).toBeUndefined();
      expect(pkg.peerDependencies[name]).toBeDefined();
    }
  });

  it("pins @slopkit/runtime-client to the 0.5 supervisor contract", () => {
    // Minor-pinned on purpose: CI installs whatever `latest` is, and
    // `scripts/install-latest-runtime-client.sh` fails when that is outside this
    // range, so a new 0.x minor arrives here as a deliberate bump instead of a
    // silent upgrade of every run.
    expect(pkg.dependencies["@slopkit/runtime-client"]).toMatch(/^\^0\.5\./);
  });
});
