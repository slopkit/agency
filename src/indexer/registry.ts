/**
 * The registry of project knowledge bases, as markdown.
 *
 * `shared/projects/index.md` is the one page that maps a slug to the project it
 * describes. A plain file listing cannot carry that mapping, and it is the only
 * thing that makes a page reachable from a session whose checkout is a
 * different repository (the operator's scratch clone, the steward's agency
 * clone). The table is rendered here so the map run and the backfill write one
 * shape, and parse-then-render round-trips are stable.
 */
import { projectIndexPath, projectSlug } from "./slug.ts";

export type ProjectRegistryEntry = {
  slug: string;
  /** GitLab project path, e.g. `slopkit/agency`. */
  project: string;
  /** Memory path of the project's `index.md`, e.g. `shared/projects/x/index.md`. */
  page: string;
  /** One line, written by the map run from the project's own index page. */
  summary: string;
  /** Date of the last map run that wrote the row, or `""` when unknown. */
  updated: string;
};

const HEADER = [
  "# Project knowledge bases",
  "",
  "One row per project. The map run writes the table; every role reads it.",
  "A row is a discovery aid; the page is the source (the third column).",
  "",
  "| Slug | Project | Page | Summary | Updated |",
  "| --- | --- | --- | --- | --- |",
];

function cell(value: string): string {
  // The table is pipe-delimited. A summary is model-written prose, so the one
  // character that would break the row is escaped rather than trusted.
  return value.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
}

function unCellCode(value: string): string {
  return value
    .trim()
    .replace(/^`+|`+$/g, "")
    .replace(/\\\|/g, "|")
    .trim();
}

function unCellText(value: string): string {
  return value.trim().replace(/\\\|/g, "|").trim();
}

function renderRow(entry: ProjectRegistryEntry): string {
  return `| \`${cell(entry.slug)}\` | \`${cell(entry.project)}\` | \`${cell(entry.page)}\` | ${
    cell(entry.summary)
  } | ${cell(entry.updated)} |`;
}

function rowCells(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|")) return null;
  return trimmed.replace(/^\|/, "").replace(/\|$/, "").split(/(?<!\\)\|/);
}

function parseRowLine(line: string): ProjectRegistryEntry | null {
  const cells = rowCells(line);
  if (!cells || cells.length < 3) return null;
  const slug = unCellCode(cells[0] ?? "");
  const project = unCellCode(cells[1] ?? "");
  // The header row and its separator are the only rows that name no project.
  if (!slug || !project || slug === "Slug" || /^-+$/.test(slug)) return null;
  return {
    slug,
    project,
    page: unCellCode(cells[2] ?? ""),
    summary: unCellText(cells[3] ?? ""),
    updated: unCellText(cells[4] ?? ""),
  };
}

function isHeaderRow(line: string): boolean {
  const cells = rowCells(line);
  if (!cells || cells.length < 2) return false;
  return unCellCode(cells[0] ?? "") === "Slug" &&
    unCellCode(cells[1] ?? "") === "Project";
}

function isSeparatorRow(line: string): boolean {
  const cells = rowCells(line);
  return cells !== null && cells.length >= 3 &&
    cells.every((value) => /^:?-{3,}:?$/.test(value.trim()));
}

function sameEntry(a: ProjectRegistryEntry, b: ProjectRegistryEntry): boolean {
  return a.slug === b.slug && a.project === b.project && a.page === b.page &&
    a.summary === b.summary && a.updated === b.updated;
}

/** The registry page as a string, rows sorted by project path. */
export function renderProjectRegistry(
  entries: readonly ProjectRegistryEntry[],
): string {
  const rows = [...entries]
    .sort((a, b) => a.project.localeCompare(b.project))
    .map(renderRow);
  return `${[...HEADER, ...rows].join("\n")}\n`;
}

/** Parse a registry page. Unknown rows are ignored, never invented. */
export function parseProjectRegistry(
  markdown: string,
): ProjectRegistryEntry[] {
  const entries: ProjectRegistryEntry[] = [];
  for (const line of markdown.split("\n")) {
    const entry = parseRowLine(line);
    if (entry) entries.push(entry);
  }
  return entries;
}

/**
 * Insert or replace one project's row, keeping every other row byte-identical.
 *
 * Re-rendering the whole table would normalise rows nobody touched, so an
 * existing table is edited line by line: the target row changes in place, a new
 * row is inserted in project-path order, and the header is rendered only when
 * the table does not exist yet.
 */
export function upsertRegistryEntry(
  markdown: string,
  entry: ProjectRegistryEntry,
): string {
  const lines = markdown === "" ? [] : markdown.split("\n");
  const headerIndex = lines.findIndex(isHeaderRow);
  if (headerIndex < 0) {
    const entries = parseProjectRegistry(markdown).filter(
      (candidate) => candidate.slug !== entry.slug,
    );
    entries.push(entry);
    return renderProjectRegistry(entries);
  }

  let replaced = false;
  const output: string[] = [];
  for (const line of lines) {
    const row = parseRowLine(line);
    if (row && row.slug === entry.slug) {
      if (replaced) continue;
      replaced = true;
      output.push(sameEntry(row, entry) ? line : renderRow(entry));
      continue;
    }
    output.push(line);
  }
  if (!replaced) {
    const separator = lines[headerIndex + 1];
    const headerEnd = separator !== undefined && isSeparatorRow(separator)
      ? headerIndex + 1
      : headerIndex;
    let insertAt = -1;
    let lastData = -1;
    for (let i = 0; i < output.length; i++) {
      const row = parseRowLine(output[i] ?? "");
      if (!row) continue;
      lastData = i;
      if (row.project.localeCompare(entry.project) > 0) {
        insertAt = i;
        break;
      }
    }
    if (insertAt < 0) insertAt = lastData >= 0 ? lastData + 1 : headerEnd + 1;
    output.splice(insertAt, 0, renderRow(entry));
  }
  return output.join("\n");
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

const HEADING_RE = /^\s{0,3}#{1,6}(?:\s|$)/;
const TABLE_ROW_RE = /^\s*\|/;
const RULE_RE = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
const FENCE_RE = /^\s*(?:```|~~~)/;
const LIST_RE = /^\s{0,3}(?:[-*+]|\d+[.)])\s+/;

/**
 * The one-line summary a project's index page leads with.
 *
 * Frontmatter, a leading heading, a table or a fenced block is skipped; the
 * first prose paragraph is joined into one line. A missing or malformed lead
 * is an empty summary rather than invented text, and the caller escapes the
 * cell so a pipe or backtick cannot break the row.
 */
export function pageSummary(markdown: string): string {
  const normalized = markdown.replace(/\r\n?/g, "\n");
  const raw = normalized.split("\n");
  let start = 0;
  if ((raw[0] ?? "").trim() === "---") {
    const end = raw.findIndex(
      (line, index) => index > 0 && (line.trim() === "---" || line.trim() === "..."),
    );
    if (end > 0) start = end + 1;
  }

  let inFence = false;
  const paragraph: string[] = [];
  for (let i = start; i < raw.length; i++) {
    const line = raw[i] ?? "";
    const trimmed = line.trim();
    if (FENCE_RE.test(line)) {
      if (paragraph.length > 0) break;
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (!trimmed) {
      if (paragraph.length > 0) break;
      continue;
    }
    if (paragraph.length === 0) {
      if (HEADING_RE.test(line) || TABLE_ROW_RE.test(line) || RULE_RE.test(line)) {
        continue;
      }
      paragraph.push(trimmed);
      continue;
    }
    if (
      HEADING_RE.test(line) || TABLE_ROW_RE.test(line) || RULE_RE.test(line) ||
      LIST_RE.test(line)
    ) {
      break;
    }
    paragraph.push(trimmed);
  }
  return paragraph.join(" ").replace(/\s+/g, " ").trim();
}
