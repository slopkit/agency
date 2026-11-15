import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The devenv layer is the only way a session enters a project's dev shell, and
 * its two guarantees failed silently before: the layer documented that the
 * runtime provides `nix` (it does not, in practice), and the sandbox could not
 * reach a package registry. Both are cheap to drop in an edit and expensive to
 * notice, because the symptom is an agent that gives up and reports work it
 * never verified. The flake check `agency-devenv-layers` is the built proof;
 * this keeps the reason visible in the package pipeline every MR runs.
 */
describe("devenv layer", () => {
  const nix = readFileSync("layers/devenv/default.nix", "utf8");
  const agents = readFileSync("layers/devenv/AGENTS.md", "utf8");

  it("ships the engine, not only the CLI that shells out to it", () => {
    expect(nix).toContain("pkgs.nix");
    expect(nix).toContain("pkgs.devenv");
  });

  it("reaches the registries an install uses", () => {
    for (
      const domain of [
        "registry.npmjs.org",
        "index.crates.io",
        "static.crates.io",
        "proxy.golang.org",
        "pypi.org",
        "files.pythonhosted.org",
      ]
    ) {
      expect(nix).toContain(`domain = "${domain}"`);
    }
  });

  it("installs with lifecycle scripts off, beside the role token", () => {
    // The session carries the role's GITLAB_TOKEN, so a package's postinstall is
    // code execution in the same process as a credential. The guidance is part
    // of the layer's job, not a footnote in the skill.
    expect(agents).toContain("npm install --ignore-scripts");
    expect(agents).toContain("GITLAB_TOKEN");
  });

  it("names the registry host instead of the whole npm domain", () => {
    // The wildcard also admits www.npmjs.com and every sibling; an install only
    // dials registry.npmjs.org, so the wildcard is a wider door than it looks.
    expect(nix).not.toContain('"*.npmjs.org"');
  });

  it("keeps the caches a fresh checkout rebuilds", () => {
    expect(nix).toContain('".cache/nix"');
    expect(nix).toContain('".npm"');
  });

  it("tells the agent to enter the project's shell and to report a missing tool", () => {
    expect(agents).toContain("devenv shell -- <command>");
    expect(agents).toContain("A check that ran outside the dev shell is not proof");
    expect(agents).toContain("Report the missing tool");
    expect(agents).toContain("starts on a fresh checkout");
  });

  it("is proven by a flake check that CI actually builds", () => {
    const flake = readFileSync("flake.nix", "utf8");
    const ci = readFileSync(".gitlab-ci.yml", "utf8");
    expect(flake).toContain("agency-devenv-layers");
    expect(ci).toContain("'.#checks.x86_64-linux.agency-devenv-layers'");
  });
});
