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
