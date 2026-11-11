/**
 * Merge-request description with owned blocks.
 *
 * A description carries two blocks. The planning block is written while the
 * plan is written; the execution block is written by the developer after the
 * code exists. HTML-comment markers delimit them, so a write replaces its own
 * block and leaves the other block — and any human text between them — alone.
 *
 * The plan block is the record of what was agreed. A developer reports
 * deviations in `What was built`, never by editing the plan block to match the
 * shipped result.
 */
import { identityForRole } from "../../agents/identities.ts";
import { KIT } from "../../gitlab/labels.ts";
import type { KitRole } from "../../roles.ts";
import type { StepRunner } from "../step.ts";
import type { ToolContext } from "../types.ts";
import { assertAllowed } from "./acl.ts";

export const DESCRIPTION_SECTIONS = ["plan", "execution", "body"] as const;
export type DescriptionSection = (typeof DESCRIPTION_SECTIONS)[number];

const MARKERS = {
  plan: ["<!-- kit:plan -->", "<!-- /kit:plan -->"],
  execution: ["<!-- kit:execution -->", "<!-- /kit:execution -->"],
} as const;

const SECTION_OWNERS: Record<DescriptionSection, readonly KitRole[]> = {
  plan: ["scaffolder", "planner", "guardian", "janitor", "steward", "operator"],
  execution: ["developer", "operator"],
  body: ["documenter", "operator"],
};

/** Headings a section must carry; an empty execution block is allowed. */
export const REQUIRED_HEADINGS: Record<
  Exclude<DescriptionSection, "body">,
  readonly string[]
> = {
  plan: ["## Problem", "## What changes", "## Acceptance criteria"],
  execution: ["## What was built", "## Proof"],
};

export const BODY_HEADINGS = [
  "## What was documented",
  "## What was not documented",
] as const;

export type UpdateDescriptionInput = {
  section: DescriptionSection;
  markdown: string;
  /**
   * A named MR, for a session with no MR context — a scheduled steward run has
   * no `CI_MERGE_REQUEST_IID`, and `mr_open_draft` just returned the iid it
   * opened. Omitted, the tool writes the session's MR, as it always has.
   */
  mrIid?: number;
};

export type UpdateDescriptionOutput = {
  updated: boolean;
  section: DescriptionSection;
  characters: number;
};

function missingHeadings(
  markdown: string,
  headings: readonly string[],
): string[] {
  return headings.filter(
    (heading) =>
      !markdown.split("\n").some((line) => line.trim() === heading),
  );
}

function renderBlock(
  section: Exclude<DescriptionSection, "body">,
  markdown: string,
): string {
  const [open, close] = MARKERS[section];
  const body = markdown.trim();
  return body.length > 0
    ? `${open}\n\n${body}\n\n${close}`
    : `${open}\n${close}`;
}

/**
 * Replace one marker block in place. A missing block is appended, so a
 * description written by `mr_open_draft` with no body still ends up with the
 * planning block first.
 */
export function replaceBlock(
  description: string,
  section: Exclude<DescriptionSection, "body">,
  markdown: string,
): string {
  const [open, close] = MARKERS[section];
  const start = description.indexOf(open);
  const end = start === -1 ? -1 : description.indexOf(close, start);
  const rendered = renderBlock(section, markdown);

  if (start !== -1 && end !== -1) {
    return `${description.slice(0, start)}${rendered}${
      description.slice(end + close.length)
    }`.trim();
  }

  const existing = description.trim();
  return existing.length > 0 ? `${existing}\n\n${rendered}` : rendered;
}

export async function updateDescription(
  ctx: ToolContext,
  data: UpdateDescriptionInput,
  step: StepRunner,
): Promise<UpdateDescriptionOutput> {
  assertAllowed(ctx, "mr.updateDescription");

  const named = data.mrIid;
  const mrIid = named ?? ctx.mrIid;
  if (!mrIid) {
    throw new Error(
      "No merge request iid in context; pass mrIid to write a named MR",
    );
  }

  if (!SECTION_OWNERS[data.section].includes(ctx.role)) {
    throw new Error(
      `section "${data.section}" is written by ${
        SECTION_OWNERS[data.section].join(", ")
      }; this session is ${ctx.role}`,
    );
  }

  // One read for both checks: the section rules above need the labels, and a
  // named MR needs its author.
  const mr = await ctx.gitlab.getMergeRequest(mrIid);
  if (named !== undefined) {
    // An explicit iid must not be a way around the lane: a role writes the MRs
    // its own identity opened. The username comes from the identity table that
    // mints the token, so a renamed persona cannot leave the check comparing
    // against a template nobody uses.
    const identity = identityForRole(ctx.role);
    const author = mr.author?.username;
    if (!identity || author !== identity.username) {
      throw new Error(
        `MR !${mrIid} was opened by ${
          author ? `@${author}` : "an unknown author"
        }; this session is ${
          identity?.username ?? ctx.role
        } and may only write an MR it opened`,
      );
    }
  }
  const docs = mr.labels.includes(KIT.docs);
  if (docs && data.section !== "body") {
    throw new Error(
      'this is a kit::docs MR; pass section "body" with the docs description',
    );
  }
  if (!docs && data.section === "body") {
    throw new Error(
      'section "body" is for kit::docs MRs; use "plan" or "execution"',
    );
  }

  const markdown = data.markdown.trim();
  if (data.section === "body") {
    const missing = missingHeadings(markdown, BODY_HEADINGS);
    if (missing.length > 0) {
      throw new Error(
        `section "body" for a docs MR is missing ${missing.join(", ")}`,
      );
    }
  } else if (!(data.section === "execution" && markdown.length === 0)) {
    const missing = missingHeadings(markdown, REQUIRED_HEADINGS[data.section]);
    if (missing.length > 0) {
      throw new Error(
        `section "${data.section}" is missing ${missing.join(", ")}`,
      );
    }
  }

  const description = data.section === "body"
    ? markdown
    : replaceBlock(mr.description ?? "", data.section, markdown);

  await step.do("update-description", async () => {
    await ctx.gitlab.updateMergeRequest(mrIid, { description });
    return null;
  });

  return {
    updated: true,
    section: data.section,
    characters: description.length,
  };
}
