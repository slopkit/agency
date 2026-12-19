import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";

/** The repository root containing `dir`, or `null` when there is none. */
function enclosingGitRoot(dir: string): string | null {
  let current = dir;
  for (;;) {
    if (existsSync(join(current, ".git"))) return current;
    const parent = dirname(current);
    if (parent === current) return null;
    current = parent;
  }
}

/**
 * Where pushed paths are read from.
 *
 * `CI_PROJECT_DIR` is authoritative inside a pipeline. Otherwise resolve the
 * checkout instead of trusting the process cwd: a session that starts one
 * directory above the clone (or inside a subdirectory) still pushes paths
 * relative to the repository. Pushing from the bare workdir is how
 * `test-…/hello.txt` landed on a branch next to the real `hello.txt`.
 */
export function projectRoot(): string {
  const ci = (process.env.CI_PROJECT_DIR || "").trim();
  if (ci) return ci;
  const cwd = process.cwd();
  const enclosing = enclosingGitRoot(cwd);
  if (enclosing) return enclosing;
  // An empty workdir that holds exactly one fresh clone: take it. Several
  // candidates are ambiguous, and a wrong choice commits under the wrong root.
  try {
    const clones = readdirSync(cwd, { withFileTypes: true })
      .filter((entry) =>
        entry.isDirectory() && existsSync(join(cwd, entry.name, ".git"))
      )
      .map((entry) => join(cwd, entry.name));
    if (clones.length === 1) return clones[0]!;
  } catch {
    // Unreadable cwd: fall through to it and let the caller's `access` fail.
  }
  return cwd;
}
