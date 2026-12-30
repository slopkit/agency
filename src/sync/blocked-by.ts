/**
 * The `blocked_by` list on a task plan's header: the one machine-readable
 * record of the merge requests a task waits on.
 *
 * The header is read raw rather than through `parseFrontmatter`, whose flat
 * scalar map turns an empty value and a YAML block list into the same empty
 * string — which would hand off a blocked task. Only one flat comma-separated
 * line of positive merge request numbers is a valid list; anything else that is
 * present is unparseable, never empty.
 */

export type BlockedByParse =
  | { ok: true; blockers: number[] }
  | { ok: false; reason: string };

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;
const TOP_LEVEL_KEY = /^[A-Za-z0-9_.-]+\s*:/;

/**
 * Parse the task plan header's `blocked_by` key.
 *
 * An absent key or an empty value means no blockers. A present value that is
 * not a comma-separated list of positive merge request numbers, or a value
 * continued on another line, is unparseable. Duplicates collapse to one.
 */
export function parseBlockedByHeader(markdown: string): BlockedByParse {
  const match = markdown.match(FRONTMATTER_RE);
  if (!match) return { ok: true, blockers: [] };
  const lines = match[1].split(/\r?\n/);
  const keyIndex = lines.findIndex((line) => /^blocked_by\s*:/.test(line));
  if (keyIndex === -1) return { ok: true, blockers: [] };

  for (let i = keyIndex + 1; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    // An indented line, a block-list marker or a bare continuation line all
    // belong to this key: the list is one flat line or it is unparseable.
    if (/^\s/.test(line) || line.startsWith("-") || !TOP_LEVEL_KEY.test(line)) {
      return {
        ok: false,
        reason: "blocked_by is not a flat comma-separated list",
      };
    }
    break;
  }

  const colon = lines[keyIndex].indexOf(":");
  return parseBlockedByValue(lines[keyIndex].slice(colon + 1).trim());
}

function parseBlockedByValue(raw: string): BlockedByParse {
  let value = raw;
  if (
    value.length >= 2 &&
    ((value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'")))
  ) {
    value = value.slice(1, -1).trim();
  }
  if (value === "") return { ok: true, blockers: [] };

  const blockers: number[] = [];
  for (const item of value.split(",")) {
    const token = item.trim();
    if (!/^[1-9][0-9]*$/.test(token)) {
      return {
        ok: false,
        reason: "blocked_by is not a list of positive merge request numbers",
      };
    }
    const number = Number(token);
    if (!Number.isSafeInteger(number)) {
      return {
        ok: false,
        reason: "blocked_by is not a list of positive merge request numbers",
      };
    }
    if (!blockers.includes(number)) blockers.push(number);
  }
  return { ok: true, blockers };
}
