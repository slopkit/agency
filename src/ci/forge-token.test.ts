import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The group defines `GITLAB_TOKEN`, and a group variable outranks a job's
 * `variables:` block. A line there says one token and the job runs with
 * another, so a job that needs a stronger one assigns it inside `script:`.
 */
describe("GITLAB_TOKEN in the CI files", () => {
  it.each([".gitlab-ci.yml", "templates/gitlab-ci/agentic.yml"])(
    "%s never assigns it through variables:",
    (file) => {
      const assigned = readFileSync(file, "utf8")
        .split("\n")
        .flatMap((line, index) => (/^\s+GITLAB_TOKEN:/.test(line) ? [index + 1] : []));
      expect(assigned).toEqual([]);
    },
  );
});
