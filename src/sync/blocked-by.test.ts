import { describe, expect, it } from "vitest";
import { parseBlockedByHeader } from "./blocked-by.ts";

function plan(header: string): string {
  return `---\ntitle: A task\nstatus: "status::draft"\n${header}---\n\n# A task\n`;
}

describe("parseBlockedByHeader", () => {
  it("reads an absent key as no blockers", () => {
    expect(parseBlockedByHeader(plan(""))).toEqual({ ok: true, blockers: [] });
    expect(parseBlockedByHeader("# no header\n")).toEqual({
      ok: true,
      blockers: [],
    });
  });

  it("reads an empty value as no blockers", () => {
    expect(parseBlockedByHeader(plan("blocked_by:\n"))).toEqual({
      ok: true,
      blockers: [],
    });
    expect(parseBlockedByHeader(plan('blocked_by: ""\n'))).toEqual({
      ok: true,
      blockers: [],
    });
  });

  it("reads a single number, a comma list, spaces and quotes alike", () => {
    expect(parseBlockedByHeader(plan("blocked_by: 442\n"))).toEqual({
      ok: true,
      blockers: [442],
    });
    expect(parseBlockedByHeader(plan("blocked_by: 442, 443\n"))).toEqual({
      ok: true,
      blockers: [442, 443],
    });
    expect(parseBlockedByHeader(plan('blocked_by: "442,443"\n'))).toEqual({
      ok: true,
      blockers: [442, 443],
    });
    expect(parseBlockedByHeader(plan("blocked_by: ' 442 , 443 '\n"))).toEqual({
      ok: true,
      blockers: [442, 443],
    });
  });

  it("collapses duplicates to one blocker", () => {
    expect(parseBlockedByHeader(plan("blocked_by: 442,443,442\n"))).toEqual({
      ok: true,
      blockers: [442, 443],
    });
  });

  it("keeps a real task plan header's other keys out of the answer", () => {
    const markdown = `---
title: A blocked task
status: "status::draft"
kind: task
parent: an-epic
spec: a-spec
mr_iid: 470
blocked_by: 469
---
# A blocked task
`;
    expect(parseBlockedByHeader(markdown)).toEqual({
      ok: true,
      blockers: [469],
    });
  });

  it.each([
    ["a YAML block list", "blocked_by:\n  - 442\n  - 443\n"],
    ["a block list at column zero", "blocked_by:\n- 442\n"],
    ["an indented continuation", "blocked_by: 442,\n  443\n"],
    ["a bare continuation", "blocked_by:\n442\n"],
    ["a trailing comma", "blocked_by: 442,443,\n"],
    ["an empty item", "blocked_by: 442,,443\n"],
    ["zero", "blocked_by: 0\n"],
    ["a negative number", "blocked_by: -442\n"],
    ["non-numeric text", "blocked_by: 442 and 443\n"],
    ["a foreign merge request", "blocked_by: 442,group/other#4\n"],
    ["a flow sequence", "blocked_by: [442, 443]\n"],
  ])("refuses %s as unparseable, never empty", (_label, header) => {
    const parsed = parseBlockedByHeader(plan(header));
    expect(parsed.ok).toBe(false);
  });
});
