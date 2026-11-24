/**
 * The one line every role's brief carries about its project's knowledge base.
 *
 * A registry link is a hop an agent will skip when it is already mid-task, so
 * the brief names the page itself. The wording is deliberately an instruction
 * about *when* to read it: before planning or changing code, which is the
 * moment the knowledge changes the outcome.
 */
import { projectIndexPath } from "./slug.ts";

/** Roles whose sessions span projects, so a single concrete path would be wrong. */
const MULTI_PROJECT_ROLES = new Set(["steward", "operator"]);

const BENEFIT =
  "it carries the decisions behind the code, the options already rejected, the " +
  "known issues that are still real, and a code map that routes to the right module";

export function projectKnowledgeBlock(
  projectPath: string,
  role?: string,
): string {
  if (role && MULTI_PROJECT_ROLES.has(role)) {
    return [
      "## Project knowledge",
      "Each project has a knowledge base in the memory wiki under " +
      "`shared/projects/<slug>/index.md`. `memory_project_list` maps every " +
      "project path to its page. Read the page of the project you are working " +
      `on with \`memory_read\` before planning or changing code: ${BENEFIT}.`,
    ].join("\n");
  }
  if (!projectPath.trim()) return "";
  // The scope is `shared`; the block names the root so a reader can pass the
  // path to `memory_read` unchanged.
  const page = `shared/${projectIndexPath(projectPath)}`;
  return [
    "## Project knowledge",
    `This project's knowledge base is \`${page}\` in the memory wiki. ` +
    `Read it with \`memory_read\` before planning or changing code: ${BENEFIT}. ` +
    "`memory_project_list` lists every project's page.",
  ].join("\n");
}
