import { cp, copyFile, lstat, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { AgentRole } from "../gitlab/labels.ts";

export type BuildDevenvImportsOpts = {
  agencyRoot: string;
  role: AgentRole;
  projectHasDevenv: boolean;
  includeProject: boolean;
};

/**
 * Sandbox `devenv.yaml` import order (all relative — devenv 2.x forbids
 * absolute imports and out-of-tree symlinks):
 * `./agent-devenv/common` → `./agent-devenv/roles/<role>` → optional `./repo`.
 * Root `devenv.nix` is the local overlay (do not list `.` in imports).
 */
export function buildDevenvImports(opts: BuildDevenvImportsOpts): string[] {
  const imports = [
    "./agent-devenv/common",
    `./agent-devenv/roles/${opts.role}`,
  ];
  if (opts.includeProject && opts.projectHasDevenv) {
    imports.push("./repo");
  }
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

/** Minimal local overlay; agency packages come from imported agent-devenv. */
export const SANDBOX_DEVENV_NIX = `{ ... }: {\n  # Local overlay (sandbox-specific tweaks go here).\n}\n`;

/**
 * Flue skills resolve bare imports (e.g. `@flue/runtime/internal`) from
 * process.cwd(). Symlink agency node_modules into the sandbox so ESM finds them.
 */
export async function ensureAgencyNodeModulesLink(
  sandboxDir: string,
  agencyRoot: string,
): Promise<void> {
  const linkPath = join(sandboxDir, "node_modules");
  const target = join(agencyRoot, "node_modules");
  try {
    const st = await lstat(linkPath);
    if (st.isSymbolicLink()) return;
    await rm(linkPath, { recursive: true, force: true });
  } catch {
    // missing — create below
  }
  await symlink(target, linkPath, "dir");
}

/**
 * Materialize agency agent-devenv + secretspec into the sandbox so devenv 2.x
 * can use in-tree relative imports (no absolute paths / out-of-tree symlinks).
 */
export async function materializeSandboxDevenv(opts: {
  sandboxDir: string;
  agencyRoot: string;
  role: AgentRole;
  projectHasDevenv: boolean;
  includeProject: boolean;
  generateYaml?: typeof generateDevenvYaml;
}): Promise<void> {
  const generate = opts.generateYaml ?? generateDevenvYaml;
  const srcDevenv = join(opts.agencyRoot, "agent-devenv");
  const dstDevenv = join(opts.sandboxDir, "agent-devenv");
  await cp(srcDevenv, dstDevenv, { recursive: true, force: true });
  await copyFile(
    join(srcDevenv, "secretspec.toml"),
    join(opts.sandboxDir, "secretspec.toml"),
  );
  await writeFile(join(opts.sandboxDir, "devenv.nix"), SANDBOX_DEVENV_NIX, "utf8");
  await writeFile(
    join(opts.sandboxDir, "devenv.yaml"),
    generate({
      agencyRoot: opts.agencyRoot,
      role: opts.role,
      projectHasDevenv: opts.projectHasDevenv,
      includeProject: opts.includeProject,
    }),
    "utf8",
  );
  await ensureAgencyNodeModulesLink(opts.sandboxDir, opts.agencyRoot);
}
