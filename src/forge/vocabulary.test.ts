import { describe, expect, it } from "vitest";
import { forgeText, forgeToolName } from "./vocabulary.ts";

describe("forgeText", () => {
  it("leaves GitLab text alone", () => {
    expect(forgeText("Call mr_comment on MR !12.", "gitlab")).toBe(
      "Call mr_comment on MR !12.",
    );
  });

  it("speaks GitHub's words on GitHub", () => {
    expect(
      forgeText(
        "Open a merge request, then call `mr_set_status` on MR !12 (see !3). Merge requests on GitLab; MRs != 0.",
        "github",
      ),
    ).toBe(
      "Open a pull request, then call `pr_set_status` on PR #12 (see #3). Pull requests on GitHub; PRs != 0.",
    );
  });

  it("keeps agency's label names and words that only contain MR", () => {
    expect(forgeText("Set status::ready on MRI scans; mr_iid stays", "github")).toBe(
      "Set status::ready on MRI scans; mr_iid stays",
    );
  });
});

describe("forgeToolName", () => {
  it("renames mr_ tools on GitHub only", () => {
    expect(forgeToolName("mr_merge", "github")).toBe("pr_merge");
    expect(forgeToolName("mr_merge", "gitlab")).toBe("mr_merge");
    expect(forgeToolName("web_search", "github")).toBe("web_search");
  });
});
