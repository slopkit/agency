import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { STATUS } from "../gitlab/labels.ts";

const overlayRoot = join(import.meta.dirname, "../../gitlab-overlay");
const overlayViews = join(overlayRoot, "overlay/app/views");
const kitViews = join(overlayViews, "kit");
const logicPath = join(kitViews, "kit-logic.js");
const uiPath = join(kitViews, "kit-ui.js");

type PageContext = {
  kind: "merge_request" | "issue" | "other";
  projectId: string;
  iid: number | null;
};

type HumanAction = {
  id: string;
  label: string;
  add: string[];
  remove: string[];
  needNote: boolean;
};

type MrTabsFacade = {
  currentTab?: string;
  currentAction?: string;
  resetViewContainer?: () => void;
  rapidDiffsApp?: { hide?: () => void };
  rapidDiffsToggle?: { classList: { add: (name: string) => void } };
  eventHub?: { $emit?: (event: string, action: string) => void };
};

/** What the shipped classic script publishes on `window`. */
type KitLogic = {
  STATUS: Record<string, string>;
  parseStatus: (labels: string[]) => string | null;
  parsePage: (pathname: string, projectId: string) => PageContext;
  humanActions: (status: string | null) => HumanAction[];
  isAgentJobName: (name: string) => boolean;
  leaveDiffsLayout: (mrTabs: MrTabsFacade | null | undefined) => void;
};

type Sandbox = { window: Record<string, unknown> };

/**
 * Evaluate the file GitLab actually inlines. A classic script has no exports, so
 * the sandbox supplies only a `window` and the namespace is read off it. Anything
 * the script does to the DOM or the network throws here.
 */
function evaluate(sandbox: Sandbox): void {
  vm.runInNewContext(readFileSync(logicPath, "utf8"), sandbox, {
    filename: logicPath,
  });
}

function loadShippedLogic(sandbox: Sandbox = { window: {} }): KitLogic {
  evaluate(sandbox);
  const logic = sandbox.window.__kitLogic as KitLogic | undefined;
  if (!logic) throw new Error(`${logicPath} published no window.__kitLogic`);
  return logic;
}

const shipped = loadShippedLogic();

describe("the shipped status vocabulary", () => {
  it("is exactly the repo's STATUS, key for key", () => {
    expect(shipped.STATUS).toEqual({ ...STATUS });
  });

  it("evaluates twice to the same rules, so a double render cannot skip them", () => {
    const sandbox: Sandbox = { window: {} };
    evaluate(sandbox);
    const twice = loadShippedLogic(sandbox);
    expect(twice.STATUS).toEqual({ ...STATUS });
    expect(twice.parseStatus(["status::blocked"])).toBe(STATUS.blocked);
  });
});

describe("parseStatus (shipped)", () => {
  it("picks the status::* label", () => {
    expect(shipped.parseStatus(["kit::task", "status::draft", "backend"])).toBe(
      STATUS.draft,
    );
  });

  it("returns null when none", () => {
    expect(shipped.parseStatus(["kit::task"])).toBeNull();
  });
});

describe("parsePage (shipped)", () => {
  /** Every failure names the shipped file, because that is what is asserted. */
  function classify(pathname: string): PageContext {
    return shipped.parsePage(pathname, "12");
  }

  it("reads merge request iid under /diffs", () => {
    const ctx = classify("/dev-agency/app/-/merge_requests/42/diffs");
    expect(ctx, `${logicPath} classifies a diffs page`).toEqual({
      kind: "merge_request",
      projectId: "12",
      iid: 42,
    });
  });

  // Both forms classified as an issue before this MR and still do: the pattern
  // is a substring match, so these are regressions, not a behaviour fix.
  it("classifies the scoped issue url GitLab serves", () => {
    const ctx = classify("/dev-agency/app/-/issues/7");
    expect(ctx.kind, `${logicPath} classifies /-/issues/N`).toBe("issue");
    expect(ctx.iid, `${logicPath} reads the /-/issues/N iid`).toBe(7);
  });

  it("classifies the bare issue url", () => {
    const ctx = classify("/dev-agency/app/issues/9");
    expect(ctx.kind, `${logicPath} classifies /issues/N`).toBe("issue");
    expect(ctx.iid, `${logicPath} reads the /issues/N iid`).toBe(9);
  });

  it("calls anything else other", () => {
    expect(shipped.parsePage("/dev-agency/app/-/tree/main", "12")).toEqual({
      kind: "other",
      projectId: "12",
      iid: null,
    });
  });
});

describe("humanActions (shipped)", () => {
  it("lets a human approve a draft design", () => {
    const ids = shipped.humanActions(STATUS.draft).map((a) => a.id);
    expect(ids).toContain("approve-design");
    expect(ids).toContain("request-changes");
  });

  it("leaves approving to GitLab, not to an overlay button", () => {
    const ids = shipped.humanActions(STATUS.readyForReview).map((a) => a.id);
    expect(ids).not.toContain("approve-review");
    expect(ids).toEqual(["request-changes"]);
  });

  it("only unblocks from blocked", () => {
    expect(shipped.humanActions(STATUS.blocked).map((a) => a.id)).toEqual([
      "unblock",
    ]);
    expect(shipped.humanActions(STATUS.inProgress)).toEqual([]);
    expect(shipped.humanActions(null)).toEqual([]);
  });
});

describe("isAgentJobName (shipped)", () => {
  it("matches kit:agent:* jobs", () => {
    expect(shipped.isAgentJobName("kit:agent:developer")).toBe(true);
    expect(shipped.isAgentJobName("test-node")).toBe(false);
  });
});

describe("leaveDiffsLayout (shipped)", () => {
  it("resets GitLab diffs chrome the same way tabvue does", () => {
    const calls: string[] = [];
    const mrTabs = {
      resetViewContainer: () => calls.push("reset"),
      rapidDiffsApp: { hide: () => calls.push("hide") },
      rapidDiffsToggle: {
        classList: { add: (name: string) => calls.push(`toggle:${name}`) },
      },
      eventHub: {
        $emit: (event: string, action: string) =>
          calls.push(`${event}:${action}`),
      },
    };
    shipped.leaveDiffsLayout(mrTabs);
    expect(mrTabs).toMatchObject({
      currentTab: "kit-agents",
      currentAction: "kit-agents",
    });
    expect(calls).toEqual([
      "reset",
      "hide",
      "toggle:!gl-hidden",
      "MergeRequestTabChange:kit-agents",
    ]);
  });

  it("no-ops without mrTabs", () => {
    expect(() => shipped.leaveDiffsLayout(undefined)).not.toThrow();
    expect(() => shipped.leaveDiffsLayout(null)).not.toThrow();
  });
});

describe("the boot partial", () => {
  const boot = readFileSync(join(kitViews, "_boot.html.haml"), "utf8");
  const lines = boot
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("-#"));

  function indentOf(line: string): number {
    return line.length - line.trimStart().length;
  }

  it("inlines the logic before the UI, once, inside one guard", () => {
    const guards = lines.filter((line) =>
      /^-+ +unless @kit_ui_booted$/.test(line),
    );
    expect(guards).toHaveLength(1);

    const guardAt = lines.findIndex((line) =>
      /^-+ +unless @kit_ui_booted$/.test(line),
    );
    const logicAt = lines.findIndex((line) =>
      line.includes("app/views/kit/kit-logic.js"),
    );
    const uiAt = lines.findIndex((line) =>
      line.includes("app/views/kit/kit-ui.js"),
    );
    expect(logicAt).toBeGreaterThan(guardAt);
    expect(uiAt).toBeGreaterThan(logicAt);
    const guardIndent = indentOf(lines[guardAt] as string);
    expect(indentOf(lines[logicAt] as string)).toBeGreaterThan(guardIndent);
    expect(indentOf(lines[uiAt] as string)).toBeGreaterThan(guardIndent);
  });

  it("names only files that exist in the overlay tree", () => {
    const named = [...boot.matchAll(/"app\/views\/[^"]+"/g)].map((m) =>
      (m[0] as string).slice(1, -1),
    );
    expect(named).toEqual([
      "app/views/kit/kit-logic.js",
      "app/views/kit/kit-ui.js",
    ]);
    for (const path of named) {
      expect(existsSync(join(overlayRoot, "overlay", path))).toBe(true);
    }
  });
});

describe("the UI script", () => {
  const ui = readFileSync(uiPath, "utf8");
  const logic = readFileSync(logicPath, "utf8");

  it("reads the shipped rules instead of redefining them", () => {
    expect(ui).toContain("window.__kitLogic");
    for (const name of [
      "STATUS = {",
      "function parseStatus",
      "function parsePage",
      "function humanActions",
      "function isAgentJob",
      "function leaveDiffsLayout",
    ]) {
      expect(ui).not.toContain(name);
    }
    expect(ui).not.toContain("status::draft");
    expect(logic).not.toContain("document.");
    expect(logic).not.toContain("fetch(");
  });

  it("logs one named error and mounts nothing without the rules", () => {
    const logged: string[] = [];
    // No `document` in this sandbox: reaching the mount path would throw.
    vm.runInNewContext(
      ui,
      {
        window: {},
        console: { error: (message: string) => logged.push(message) },
      },
      { filename: uiPath },
    );
    expect(logged).toHaveLength(1);
    expect(logged[0]).toContain("window.__kitLogic");
  });

  it("publishes one global nothing else claims", () => {
    // Only the tree GitLab merges. The README names the global for a reader and
    // ships nowhere, so it is not a second claim on it.
    const touched = readdirSync(join(overlayRoot, "overlay"), {
      recursive: true,
      withFileTypes: true,
    })
      .filter((entry) => entry.isFile())
      .filter((entry) =>
        readFileSync(join(entry.parentPath, entry.name), "utf8").includes(
          "__kitLogic",
        ),
      )
      .map((entry) => relative(overlayRoot, join(entry.parentPath, entry.name)))
      .sort();
    expect(touched).toEqual([
      "overlay/app/views/kit/kit-logic.js",
      "overlay/app/views/kit/kit-ui.js",
    ]);
  });
});

describe("Agents tab overlay", () => {
  it("does not impersonate GitLab reports tabvue", () => {
    const tab = readFileSync(
      join(overlayViews, "projects/merge_requests/_reports_tab.html.haml"),
      "utf8",
    )
      .split("\n")
      .filter((line) => !line.trimStart().startsWith("-#"))
      .join("\n");
    expect(tab).not.toMatch(/tabvue/);
    expect(tab).not.toMatch(/action:\s*["']reports["']/);
    expect(tab).not.toMatch(/href:\s*["']#reports["']/);
    expect(tab).toMatch(/js-kit-agents-tab/);
    expect(tab).toMatch(/#kit-agents/);
  });

  it("does not mount the pane as GitLab #reports", () => {
    const pane = readFileSync(
      join(overlayViews, "projects/merge_requests/_reports_tab_pane.html.haml"),
      "utf8",
    );
    expect(pane).not.toMatch(/id:\s*["']reports["']/);
    expect(pane).toMatch(/kit-agents/);
  });
});
