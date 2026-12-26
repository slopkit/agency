import { describe, expect, it } from "vitest";
import {
  pageSummary,
  parseProjectRegistry,
  registryEntry,
  renderProjectRegistry,
  upsertRegistryEntry,
} from "./registry.ts";

const entry = {
  slug: "slopkit--agency",
  project: "slopkit/agency",
  page: "shared/projects/slopkit--agency/index.md",
  summary: "The agency package: roles, relay, memory tools.",
  updated: "2026-11-20",
};

describe("project registry", () => {
  it("round-trips an entry through render and parse", () => {
    const parsed = parseProjectRegistry(renderProjectRegistry([entry]));
    expect(parsed).toEqual([entry]);
  });

  it("sorts rows by project path, so a rerun diffs cleanly", () => {
    const markdown = renderProjectRegistry([
      { ...entry, slug: "z--b", project: "z/b" },
      entry,
    ]);
    const order = parseProjectRegistry(markdown).map((row) => row.project);
    expect(order).toEqual(["slopkit/agency", "z/b"]);
  });

  it("keeps a summary that contains a pipe, backticks and line breaks", () => {
    const summary = "Use `a | b` and the\nother thing.";
    const markdown = renderProjectRegistry([{ ...entry, summary }]);
    const parsed = parseProjectRegistry(markdown);
    expect(parsed[0]?.summary).toBe("Use `a | b` and the other thing.");
    expect(markdown.split("\n").filter((line) => line.startsWith("| `"))).toHaveLength(1);
  });

  it("keeps a summary that starts and ends with a backtick", () => {
    const summary = "`code` and `more`";
    const parsed = parseProjectRegistry(
      renderProjectRegistry([{ ...entry, summary }]),
    );
    expect(parsed[0]?.summary).toBe(summary);
  });

  it("replaces one project's row and leaves the others alone", () => {
    const first = renderProjectRegistry([
      entry,
      { ...entry, slug: "z--b", project: "z/b" },
    ]);
    const next = upsertRegistryEntry(first, {
      ...entry,
      summary: "Updated.",
      updated: "2026-11-21",
    });
    const parsed = parseProjectRegistry(next);
    expect(parsed).toHaveLength(2);
    expect(parsed.find((row) => row.slug === entry.slug)?.summary).toBe("Updated.");
  });

  it("leaves an untouched row byte-identical even when hand-spaced", () => {
    const handRow =
      "|`hand--row`|  `hand/row`  | `shared/projects/hand--row/index.md` |   A hand row   | 2026-10-01 |";
    const markdown = [
      "# Project knowledge bases",
      "",
      "| Slug | Project | Page | Summary | Updated |",
      "| --- | --- | --- | --- | --- |",
      handRow,
      "",
    ].join("\n");
    const next = upsertRegistryEntry(markdown, {
      ...entry,
      project: "slopkit/zeta",
      slug: "slopkit--zeta",
      page: "shared/projects/slopkit--zeta/index.md",
    });
    expect(next).toContain(handRow);
    expect(parseProjectRegistry(next)).toHaveLength(2);
  });

  it("leaves the file unchanged when the target row already matches", () => {
    const markdown = renderProjectRegistry([entry]);
    expect(upsertRegistryEntry(markdown, entry)).toBe(markdown);
  });

  it("creates the header only when the table is absent", () => {
    const created = upsertRegistryEntry("", entry);
    expect(created).toContain("# Project knowledge bases");
    expect(parseProjectRegistry(created)).toEqual([entry]);
  });

  it("states the header rules and names no layer-missing tool", () => {
    const markdown = renderProjectRegistry([entry]);
    expect(markdown).toContain("discovery aid");
    expect(markdown).toContain("map run writes the table");
    expect(markdown).toContain("the page is the source");
    expect(markdown).not.toContain("memory_read");
    expect(markdown).not.toContain("memory_project_list");
  });

  it("ignores the header and separator rows", () => {
    const parsed = parseProjectRegistry(renderProjectRegistry([]));
    expect(parsed).toEqual([]);
  });

  it("derives the page path instead of accepting one", () => {
    const derived = registryEntry({
      project: "slopkit/agency",
      summary: "x",
      updated: "2026-11-20",
    });
    expect(derived.page).toBe("shared/projects/slopkit--agency/index.md");
  });
});

describe("pageSummary", () => {
  it("takes the first prose paragraph after frontmatter and a heading", () => {
    const page = [
      "---",
      "title: Agency",
      "---",
      "",
      "# Agency",
      "",
      "The agency package: roles, relay, memory tools.",
      "It also carries the CI template.",
      "",
      "## Next",
      "Not the lead.",
    ].join("\n");
    expect(pageSummary(page)).toBe(
      "The agency package: roles, relay, memory tools. It also carries the CI template.",
    );
  });

  it("skips a table or a leading pipe and keeps pipes in the prose", () => {
    const table = [
      "# Page",
      "| a | b |",
      "| --- | --- |",
      "",
      "A lead with `a | b` in it.",
    ].join("\n");
    expect(pageSummary(table)).toBe("A lead with `a | b` in it.");
  });

  it("returns an empty summary for a missing or heading-only page", () => {
    expect(pageSummary("")).toBe("");
    expect(pageSummary("# Only a heading\n")).toBe("");
  });
});
