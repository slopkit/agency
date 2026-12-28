import { describe, expect, it } from "vitest";
import {
  ALL_AGENT_ROLES,
  docsMergeReady,
  HUMAN,
  KIT,
  LABEL_CATALOG,
  parseMrStatus,
  STATUS,
} from "./labels.ts";

describe("KIT labels", () => {
  it("exposes docs and preview kinds", () => {
    expect(KIT.docs).toBe("kit::docs");
    expect(KIT.preview).toBe("kit::preview");
  });
});

describe("parseMrStatus", () => {
  it("returns the first status::* label", () => {
    expect(parseMrStatus([KIT.task, STATUS.ready, "other"])).toBe(
      STATUS.ready,
    );
    expect(parseMrStatus([KIT.spec])).toBeNull();
  });
});

describe("docsMergeReady", () => {
  it("accepts a docs MR at deploy approval or approved without preview", () => {
    expect(docsMergeReady([KIT.docs, STATUS.deployApproved])).toBe(true);
    expect(docsMergeReady([KIT.docs, STATUS.approved])).toBe(true);
  });

  it("refuses preview, earlier statuses and non-docs MRs", () => {
    expect(docsMergeReady([KIT.docs, KIT.preview, STATUS.approved])).toBe(false);
    expect(docsMergeReady([KIT.docs, STATUS.readyForReview])).toBe(false);
    expect(docsMergeReady([KIT.task, STATUS.deployApproved])).toBe(false);
    expect(docsMergeReady([])).toBe(false);
  });
});

describe("LABEL_CATALOG", () => {
  it("covers every status, kit, and human label", () => {
    const names = new Set(LABEL_CATALOG.map((l) => l.name));
    for (
      const name of [
        ...Object.values(STATUS),
        ...Object.values(KIT),
        ...Object.values(HUMAN),
      ]
    ) {
      expect(names.has(name)).toBe(true);
    }
  });

  it("names the one human label as a question", () => {
    expect(HUMAN.question).toBe("human::question");
    expect(LABEL_CATALOG.some((l) => l.name === HUMAN.question)).toBe(true);
  });

  it("gives every label a unique, valid color", () => {
    const colors = LABEL_CATALOG.map((l) => l.color);
    expect(new Set(colors).size).toBe(colors.length);
    for (const color of colors) {
      expect(color).toMatch(/^#[0-9A-Fa-f]{6}$/);
    }
  });

  it("colors blocked red and approved green", () => {
    const color = (name: string) =>
      LABEL_CATALOG.find((l) => l.name === name)?.color;
    const red = (hex: string) => {
      const r = parseInt(hex.slice(1, 3), 16);
      const g = parseInt(hex.slice(3, 5), 16);
      const b = parseInt(hex.slice(5, 7), 16);
      return r > g && r > b;
    };
    const green = (hex: string) => {
      const r = parseInt(hex.slice(1, 3), 16);
      const g = parseInt(hex.slice(3, 5), 16);
      const b = parseInt(hex.slice(5, 7), 16);
      return g > r && g > b;
    };
    expect(red(color(STATUS.blocked)!)).toBe(true);
    expect(green(color(STATUS.approved)!)).toBe(true);
  });
});

describe("guardian role model", () => {
  it("is an agent role", () => {
    expect(ALL_AGENT_ROLES).toContain("guardian");
  });
  it("defines the protector marker label", () => {
    expect(KIT.protector).toBe("kit::protector");
  });
});

describe("janitor role model", () => {
  it("is an agent role", () => {
    expect(ALL_AGENT_ROLES).toContain("janitor");
  });
  it("defines the refactor marker label", () => {
    expect(KIT.refactor).toBe("kit::refactor");
  });
});
