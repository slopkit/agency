import { join } from "node:path";
import type { AgentRole } from "../gitlab/labels.ts";

export type BuildDevenvImportsOpts = {
  agencyRoot: string;
  role: AgentRole;
  projectHasDevenv: boolean;
  includeProject: boolean;
};

/**
 * Sandbox `devenv.yaml` import order:
 * agency common → agency role → optional project (`./repo`) → local overlay (`.`).
 * Missing project devenv → skip import (caller sets `projectHasDevenv: false`).
 */
export function buildDevenvImports(opts: BuildDevenvImportsOpts): string[] {
  const imports = [
    join(opts.agencyRoot, "agent-devenv", "common"),
    join(opts.agencyRoot, "agent-devenv", "roles", opts.role),
  ];
  if (opts.includeProject && opts.projectHasDevenv) {
    imports.push("./repo");
  }
  imports.push(".");
  return imports;
}

/**
 * Generate sandbox `devenv.yaml` with imports + SecretSpec.
 * Worker should supply secrets via `env` (or `dotenv`) from K8s Secrets —
 * not the developer keyring.
 */
export function generateDevenvYaml(opts: BuildDevenvImportsOpts): string {
  const imports = buildDevenvImports(opts);
  const importLines = imports.map((p) => `  - ${p}`).join("\n");
  return `inputs:
  nixpkgs:
    url: github:NixOS/nixpkgs/nixos-unstable

imports:
${importLines}

# Worker: set provider to env or dotenv (values from K8s Secret mounts).
secretspec:
  enable: true
  provider: env
  profile: default
`;
}
