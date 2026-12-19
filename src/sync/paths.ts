import { join } from "node:path";

export function slopkitRoot(projectRoot: string): string {
  return join(projectRoot, ".slopkit");
}

export function plansRoot(projectRoot: string): string {
  return join(slopkitRoot(projectRoot), "plans");
}

export function specsRoot(projectRoot: string): string {
  return join(slopkitRoot(projectRoot), "specs");
}

/** The two roots whose markdown mirror files can own a GitLab target. */
export const MIRROR_ROOTS = [".slopkit/specs", ".slopkit/plans"] as const;

/** Whether a repository-relative path is a markdown mirror file. */
export function isMirrorPath(path: string): boolean {
  return MIRROR_ROOTS.some((root) =>
    path.startsWith(`${root}/`) && path.endsWith(".md")
  );
}
