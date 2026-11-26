import { describe, expect, it } from "vitest";
import {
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

  it("keeps a summary that contains a pipe", () => {
    const parsed = parseProjectRegistry(
      renderProjectRegistry([{ ...entry, summary: "a | b" }]),
    );
    expect(parsed[0]?.summary).toBe("a | b");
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
