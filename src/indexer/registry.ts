/**
 * The registry of project knowledge bases, as markdown.
 *
 * `shared/projects/index.md` is the one page that maps a slug to the project it
 * describes. A plain file listing cannot carry that mapping, and it is the only
 * thing that makes a page reachable from a session whose checkout is a
 * different repository (the operator's scratch clone, the steward's agency
 * clone). The table is rendered here so the writer and the reader agree on one
 * shape, and parse-then-render round-trips are stable.
 */
import { projectIndexPath, projectSlug } from "./slug.ts";

export type ProjectRegistryEntry = {
  slug: string;
  /** GitLab project path, e.g. `slopkit/agency`. */
  project: string;
  /** Memory path of the project's `index.md`, e.g. `shared/projects/x/index.md`. */
  page: string;
  /** One line, written by the indexer from the project's own index page. */
  summary: string;
  /** Date of the last completed run, or `""` when it has never finished. */
  updated: string;
};

const HEADER = [
  "# Project knowledge bases",
  "",
  "One row per project, written by the indexer and read by every role.",
  "`memory_read` the page in the third column; `memory_project_list` reads this table.",
  "",
  "| Slug | Project | Page | Summary | Updated |",
  "| --- | --- | --- | --- | --- |",
];

function cell(value: string): string {
  // The table is pipe-delimited. A summary is model-written prose, so the one
  // character that would break the row is escaped rather than trusted.
  return value.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
}

function unCell(value: string): string {
  return value
    .trim()
    .replace(/^`+|`+$/g, "")
    .replace(/\\\|/g, "|")
    .trim();
}

/** The registry page as a string, rows sorted by project path. */
export function renderProjectRegistry(
  entries: readonly ProjectRegistryEntry[],
): string {
  const rows = [...entries]
    .sort((a, b) => a.project.localeCompare(b.project))
    .map((entry) =>
      `| \`${cell(entry.slug)}\` | \`${cell(entry.project)}\` | \`${cell(entry.page)}\` | ${
        cell(entry.summary)
      } | ${cell(entry.updated)} |`
    );
  return `${[...HEADER, ...rows].join("\n")}\n`;
}

/** Parse a registry page. Unknown rows are ignored, never invented. */
export function parseProjectRegistry(
  markdown: string,
): ProjectRegistryEntry[] {
  const entries: ProjectRegistryEntry[] = [];
  for (const line of markdown.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("|")) continue;
    const cells = trimmed.replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/);
    if (cells.length < 3) continue;
    const slug = unCell(cells[0] ?? "");
    const project = unCell(cells[1] ?? "");
    // The header row and its separator are the only rows that name no project.
    if (!slug || !project || slug === "Slug" || /^-+$/.test(slug)) continue;
    entries.push({
      slug,
      project,
      page: unCell(cells[2] ?? ""),
      summary: unCell(cells[3] ?? ""),
      updated: unCell(cells[4] ?? ""),
    });
  }
  return entries;
}

/** Insert or replace one project's row, keeping every other row. */
export function upsertRegistryEntry(
  markdown: string,
  entry: ProjectRegistryEntry,
): string {
  const existing = parseProjectRegistry(markdown).filter(
    (candidate) => candidate.slug !== entry.slug,
  );
  existing.push(entry);
  return renderProjectRegistry(existing);
}

/**
 * A registry row for a project, with the page path derived rather than passed,
 * so a caller cannot register a row that points at a page that cannot exist.
 */
export function registryEntry(opts: {
  project: string;
  summary: string;
  updated: string;
}): ProjectRegistryEntry {
  const slug = projectSlug(opts.project);
  return {
    slug,
    project: opts.project,
    page: `shared/${projectIndexPath(opts.project)}`,
    summary: opts.summary,
    updated: opts.updated,
  };
}
