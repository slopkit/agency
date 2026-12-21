/**
 * Merge-request description with owned blocks.
 *
 * A description carries three blocks. The planning block is written while the
 * plan is written; the execution block is written by the developer after the
 * code exists; the session index is written by the relay, one line per agent
 * session that worked the MR. HTML-comment markers delimit them, so a write
 * replaces its own block and leaves the other blocks — and any human text
 * between them — alone.
 *
 * The plan block is the record of what was agreed. A developer reports
 * deviations in `What was built`, never by editing the plan block to match the
 * shipped result.
 *
 * The session index is the one block no agent owns. It merges into the lines it
 * already holds instead of rewriting them, because the runtime wipes a session
 * on merge and the block is the only durable record that the session existed.
 * Push sync reads the same marker table, so a block it never authored is
 * neither a body change nor something a plan-file push may drop.
 */
import { identityForRole } from "../../agents/identities.ts";
import { KIT } from "../../gitlab/labels.ts";
import type { KitRole } from "../../roles.ts";
import type { StepRunner } from "../step.ts";
import type { ToolContext } from "../types.ts";
import { assertAllowed } from "./acl.ts";

export const DESCRIPTION_SECTIONS = ["plan", "execution", "body"] as const;
export type DescriptionSection = (typeof DESCRIPTION_SECTIONS)[number];

/**
 * Every block a document does not author, and its markers.
 *
 * `sessions` is the relay's session index; the other two belong to the tools.
 * The table is the one list both writers read: `replaceBlock` touches only the
 * block it was given, and push sync strips and carries all of them, so the
 * comparison and the write cannot disagree about which text is owned.
 */
const MARKERS = {
  plan: ["<!-- kit:plan -->", "<!-- /kit:plan -->"],
  execution: ["<!-- kit:execution -->", "<!-- /kit:execution -->"],
  sessions: ["<!-- kit:sessions -->", "<!-- /kit:sessions -->"],
} as const;

const OWNED_BLOCKS = ["plan", "execution", "sessions"] as const;
type OwnedBlock = (typeof OWNED_BLOCKS)[number];

/** The caption the session index carries above its lines. */
const SESSION_BLOCK_CAPTION = "**Agent sessions**";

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
  /** The merge request's page. */
  webUrl?: string;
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
  const range = blockRange(description, section);
  const rendered = renderBlock(section, markdown);

  if (range) {
    return `${description.slice(0, range.start)}${rendered}${
      description.slice(range.end)
    }`.trim();
  }

  const existing = description.trim();
  return existing.length > 0 ? `${existing}\n\n${rendered}` : rendered;
}

/** The lines of a description, each with the offsets it occupies. */
function lineRanges(text: string): Array<{ start: number; end: number }> {
  const ranges: Array<{ start: number; end: number }> = [];
  let start = 0;
  for (;;) {
    const newline = text.indexOf("\n", start);
    if (newline === -1) {
      ranges.push({ start, end: text.length });
      return ranges;
    }
    ranges.push({ start, end: newline });
    start = newline + 1;
  }
}

/** A code fence's character and the length of its run. */
type Fence = { char: "`" | "~"; length: number };

/** The fence a line opens, or null. A fence is three or more of one character. */
function fenceOf(line: string): Fence | null {
  const text = line.trim();
  const run = /^(`{3,}|~{3,})/.exec(text)?.[1];
  if (!run) return null;
  // A backtick fence's info string may not contain a backtick of its own.
  if (run.startsWith("`") && text.slice(run.length).includes("`")) return null;
  return { char: run[0] as "`" | "~", length: run.length };
}

/** Whether a line closes `fence`: nothing but the same character, long enough. */
function closesFence(line: string, fence: Fence): boolean {
  const text = line.trim();
  if (text.length < fence.length) return false;
  return text.split("").every((char) => char === fence.char);
}

/**
 * Indices of the lines that sit inside a fenced code span, fence lines
 * included.
 *
 * A fence that never closes is not a fence. A truncated description must not
 * hide the block below it, and reading the rest of the text as code would make
 * the block unfindable — the worse of the two failures, since a write would
 * then append a second block instead of replacing its own.
 */
function fencedLines(lines: readonly string[]): Set<number> {
  const fenced = new Set<number>();
  for (let index = 0; index < lines.length; index++) {
    const fence = fenceOf(lines[index] ?? "");
    if (!fence) continue;
    let close = -1;
    for (let ahead = index + 1; ahead < lines.length; ahead++) {
      if (closesFence(lines[ahead] ?? "", fence)) {
        close = ahead;
        break;
      }
    }
    if (close === -1) continue;
    for (let inside = index; inside <= close; inside++) fenced.add(inside);
    index = close;
  }
  return fenced;
}

/**
 * Where an owned block sits, markers included, or null when it is absent.
 *
 * A marker counts only when it is the whole line and not inside a fenced code
 * span. Prose quotes these markers — a plan, an execution block or a task's
 * notes write `` `<!-- kit:sessions -->` `` inline, and a plan that documents the
 * format fences a pair of them — and a looser match would treat that mention as
 * the block's boundary: the next write would splice from the quote to the real
 * closing marker and tear the text apart. `replaceBlock`,
 * `bodyWithoutOwnedBlocks`, `carryOwnedBlocks` and the session merge all read
 * this one function, so none of them can disagree about what a block is.
 */
function blockRange(
  description: string,
  block: OwnedBlock,
): { start: number; end: number } | null {
  const [open, close] = MARKERS[block];
  const lines = lineRanges(description);
  const fenced = fencedLines(
    lines.map((line) => description.slice(line.start, line.end)),
  );
  let opened: { start: number } | null = null;
  for (const [index, line] of lines.entries()) {
    if (fenced.has(index)) continue;
    const raw = description.slice(line.start, line.end);
    if (opened === null) {
      if (raw.trim() === open) opened = { start: line.start };
      continue;
    }
    if (raw.trim() !== close) continue;
    return {
      start: opened.start,
      end: line.start + raw.indexOf(close) + close.length,
    };
  }
  // An opening marker with no closing line is a quotation, not a block: a
  // write appends its own block rather than swallowing the rest of the text.
  return null;
}

/** One owned block, markers and all, exactly as the description carries it. */
function blockText(
  description: string,
  block: OwnedBlock,
): string | null {
  const range = blockRange(description, block);
  return range ? description.slice(range.start, range.end) : null;
}

/** The text between an owned block's markers, or null when it is absent. */
function readBlock(
  description: string,
  block: OwnedBlock,
): string | null {
  const text = blockText(description, block);
  if (text === null) return null;
  const [open, close] = MARKERS[block];
  return text.slice(text.indexOf(open) + open.length, text.lastIndexOf(close));
}

/**
 * The description with every owned block removed — what the mirrored file
 * authored, independent of what a tool or the relay wrote beside it.
 *
 * Push sync compares this, so a block the file never contained is not a change
 * and does not earn a description rewrite on every push.
 */
export function bodyWithoutOwnedBlocks(description: string): string {
  let out = description;
  for (const block of OWNED_BLOCKS) {
    for (
      let range = blockRange(out, block);
      range !== null;
      range = blockRange(out, block)
    ) {
      out = `${out.slice(0, range.start)}${out.slice(range.end)}`;
    }
  }
  return out.trim();
}

/**
 * `body` with each owned block from `from` that `body` lacks, appended.
 *
 * A whole-document write — push sync's plan mirror, a docs MR's body — would
 * otherwise erase the blocks that were written beside the body it is replacing.
 */
export function carryOwnedBlocks(
  body: string,
  from: string | null | undefined,
): string {
  const source = from ?? "";
  let out = body.replace(/\s+$/, "");
  for (const block of OWNED_BLOCKS) {
    if (readBlock(out, block) !== null) continue;
    const owned = blockText(source, block);
    if (owned === null) continue;
    out = out.length > 0 ? `${out}\n\n${owned}` : owned;
  }
  return out;
}

/** The backticked session name a session-index line is keyed by. */
function sessionNameInLine(line: string): string | null {
  return /`([^`\s]+)`/.exec(line)?.[1] ?? null;
}

/** The session block's own lines, without its markers, caption or padding. */
function sessionLines(description: string): string[] {
  const inner = readBlock(description, "sessions");
  if (inner === null) return [];
  const lines = inner.split("\n").map((line) => line.trimEnd());
  const trimBlankEnds = () => {
    while (lines.length > 0 && lines[0]?.trim() === "") lines.shift();
    while (lines.length > 0 && lines.at(-1)?.trim() === "") lines.pop();
  };
  trimBlankEnds();
  if (lines[0]?.trim() === SESSION_BLOCK_CAPTION) lines.shift();
  trimBlankEnds();
  return lines;
}

function renderSessionsBlock(lines: readonly string[]): string {
  const [open, close] = MARKERS.sessions;
  const body = [SESSION_BLOCK_CAPTION, "", ...lines].join("\n");
  return `${open}\n\n${body}\n\n${close}`;
}

/**
 * Merge one session line into the session index, keyed by session name.
 *
 * Three dispatches of one session leave one line, a line the merge did not
 * produce (another role's, a human's, one it cannot parse) is kept, and the
 * lines keep first-seen order while the set is stable. A description that
 * would come out the same is returned byte-identical, so an unchanged write
 * costs no diff on the MR.
 */
export function mergeSessionLine(description: string, line: string): string {
  const wanted = line.trim();
  const key = sessionNameInLine(wanted);
  const lines = sessionLines(description);
  let changed = false;

  const found = key === null
    ? -1
    : lines.findIndex((candidate) => sessionNameInLine(candidate) === key);
  if (found !== -1) {
    if (lines[found] !== wanted) {
      lines[found] = wanted;
      changed = true;
    }
  } else if (!lines.includes(wanted)) {
    lines.push(wanted);
    changed = true;
  }
  if (!changed) return description;

  const range = blockRange(description, "sessions");
  const rendered = renderSessionsBlock(lines);
  if (range === null) {
    const existing = description.replace(/\s+$/, "");
    return existing.length > 0 ? `${existing}\n\n${rendered}` : rendered;
  }
  return `${description.slice(0, range.start)}${rendered}${
    description.slice(range.end)
  }`;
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
  const mr = await ctx.forge.getChange(mrIid);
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

  // A docs MR's description is written as the documenter's whole body, so the
  // owned blocks are carried through rather than dropped: the session index
  // would otherwise disappear on the documenter's first run.
  const description = data.section === "body"
    ? carryOwnedBlocks(markdown, mr.description ?? "")
    : replaceBlock(mr.description ?? "", data.section, markdown);

  await step.do("update-description", async () => {
    await ctx.forge.updateChange(mrIid, { description });
    return null;
  });

  return {
    updated: true,
    section: data.section,
    characters: description.length,
    ...(mr.url ? { webUrl: mr.url } : {}),
  };
}
