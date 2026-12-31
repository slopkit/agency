export type KitFrontmatter = {
  gitlab_iid?: number;
  mr_iid?: number;
  web_url?: string;
  synced_at?: string;
  status?: string;
  title?: string;
  kind?: string;
  parent?: string;
  spec?: string;
  source_mr_iid?: number;
  split_from_mr_iid?: number;
  blocked_by?: string | number;
};

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

function parseScalar(raw: string): string | number | boolean {
  const value = raw.trim();
  if (value === "true") return true;
  if (value === "false") return false;
  if (/^-?\d+$/.test(value)) return Number(value);
  if (value.startsWith('"') && value.endsWith('"')) return unquote(value);
  if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1);
  return value;
}

/** Undo `formatYamlValue`. A hand-written value may hold a lone backslash or quote. */
function unquote(value: string): string {
  try {
    return JSON.parse(value) as string;
  } catch {
    return value.slice(1, -1);
  }
}

/** Minimal YAML-ish frontmatter (flat keys only). */
export function parseFrontmatter(
  md: string,
): { frontmatter: KitFrontmatter; body: string } {
  const match = md.match(FRONTMATTER_RE);
  if (!match) {
    return { frontmatter: {}, body: md };
  }
  const frontmatter: KitFrontmatter = {};
  for (const line of match[1].split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const idx = trimmed.indexOf(":");
    if (idx === -1) continue;
    const key = trimmed.slice(0, idx).trim();
    const value = parseScalar(trimmed.slice(idx + 1));
    (frontmatter as Record<string, unknown>)[key] = value;
  }
  return { frontmatter, body: match[2] };
}

/**
 * Add one key to a document's frontmatter without reformatting the rest.
 *
 * A parse/serialize round trip re-quotes values (`status: status::draft` becomes
 * `"status::draft"`) and drops blank lines, so a one-line backfill would arrive
 * as a rewritten file. This inserts the line and leaves every other byte alone,
 * and creates a block first when the document has none (most specs start at the
 * title, and only the ones already linked carry frontmatter).
 */
export function addFrontmatterKey(
  md: string,
  key: string,
  value: string | number,
): string {
  const { frontmatter } = parseFrontmatter(md);
  if ((frontmatter as Record<string, unknown>)[key] !== undefined) return md;
  const eol = md.includes("\r\n") ? "\r" : "";
  const line = `${key}: ${value}`;
  if (!FRONTMATTER_RE.test(md)) {
    return `---${eol}\n${line}${eol}\n---${eol}\n\n${md}`;
  }
  const lines = md.split("\n");
  const end = lines.findIndex(
    (candidate, index) => index > 0 && candidate.replace(/\r$/, "") === "---",
  );
  lines.splice(end, 0, `${line}${eol}`);
  return lines.join("\n");
}

/**
 * One raw frontmatter key with the lines that continued it (a block list or a
 * scalar continued on the next line). The flat parser drops those lines, so a
 * key that needs to reject them reads the raw entries instead.
 */
export type RawFrontmatterEntry = {
  key: string;
  /** The text after the first `:` on the key's own line, untrimmed. */
  rawValue: string;
  /** Non-blank, non-comment lines after the key line before the next key. */
  continuation: string[];
};

function frontmatterBlockRange(
  lines: readonly string[],
): { start: number; end: number } | null {
  if (!lines[0] || lines[0].replace(/\r$/, "") !== "---") return null;
  for (let index = 1; index < lines.length; index++) {
    if (lines[index].replace(/\r$/, "") === "---") {
      return { start: 1, end: index };
    }
  }
  return null;
}

function isTopLevelKeyLine(line: string): boolean {
  const bare = line.replace(/\r$/, "");
  if (!bare || /^\s/.test(bare) || bare.startsWith("#") || bare.startsWith("-")) {
    return false;
  }
  return bare.indexOf(":") > 0;
}

/** Every frontmatter entry with its continuation lines, or null with no block. */
export function rawFrontmatterEntries(
  md: string,
): RawFrontmatterEntry[] | null {
  const lines = md.split("\n");
  const block = frontmatterBlockRange(lines);
  if (!block) return null;
  const entries: RawFrontmatterEntry[] = [];
  let current: RawFrontmatterEntry | null = null;
  for (let index = block.start; index < block.end; index++) {
    const line = lines[index].replace(/\r$/, "");
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (isTopLevelKeyLine(line)) {
      const idx = line.indexOf(":");
      current = {
        key: line.slice(0, idx).trim(),
        rawValue: line.slice(idx + 1),
        continuation: [],
      };
      entries.push(current);
    } else if (current) {
      current.continuation.push(trimmed);
    }
  }
  return entries;
}

type LineRange = { start: number; end: number; eol: string };

/** Line ranges of every declaration of `key`, continuation lines included. */
function frontmatterKeyRanges(
  md: string,
  key: string,
): LineRange[] | null {
  const lines = md.split("\n");
  const block = frontmatterBlockRange(lines);
  if (!block) return null;
  const ranges: LineRange[] = [];
  let index = block.start;
  while (index < block.end) {
    const bare = lines[index].replace(/\r$/, "");
    if (!isTopLevelKeyLine(bare)) {
      index++;
      continue;
    }
    const idx = bare.indexOf(":");
    const name = bare.slice(0, idx).trim();
    let end = index + 1;
    while (
      end < block.end && !isTopLevelKeyLine(lines[end].replace(/\r$/, ""))
    ) {
      end++;
    }
    let contentEnd = end;
    while (contentEnd > index + 1) {
      const trimmed = lines[contentEnd - 1].replace(/\r$/, "").trim();
      if (trimmed !== "" && !trimmed.startsWith("#")) break;
      contentEnd--;
    }
    if (name === key) {
      ranges.push({
        start: index,
        end: contentEnd,
        eol: lines[index].endsWith("\r") ? "\r" : "",
      });
    }
    index = end;
  }
  return ranges;
}

/**
 * Replace one key's line (and any continuation lines) without reformatting the
 * rest, or add the key when it is absent. A later duplicate declaration is
 * removed so the key has one value. `value` is written verbatim.
 */
export function setFrontmatterKey(
  md: string,
  key: string,
  value: string | number,
): string {
  const ranges = frontmatterKeyRanges(md, key);
  if (!ranges || ranges.length === 0) {
    return addFrontmatterKey(md, key, value);
  }
  const lines = md.split("\n");
  const first = ranges[0];
  for (let index = ranges.length - 1; index >= 1; index--) {
    lines.splice(
      ranges[index].start,
      ranges[index].end - ranges[index].start,
    );
  }
  lines.splice(
    first.start,
    first.end - first.start,
    `${key}: ${value}${first.eol}`,
  );
  return lines.join("\n");
}

/**
 * Remove one key from a document's frontmatter without reformatting the rest.
 *
 * A block left with no keys is dropped with its delimiters so a spec brief
 * whose only key was its merge request link returns to plain markdown.
 */
export function removeFrontmatterKey(md: string, key: string): string {
  const ranges = frontmatterKeyRanges(md, key);
  if (!ranges || ranges.length === 0) return md;
  const lines = md.split("\n");
  for (let index = ranges.length - 1; index >= 0; index--) {
    lines.splice(
      ranges[index].start,
      ranges[index].end - ranges[index].start,
    );
  }
  const block = frontmatterBlockRange(lines);
  if (block) {
    const remaining = lines.slice(block.start, block.end).some((line) => {
      const trimmed = line.replace(/\r$/, "").trim();
      return trimmed !== "" && !trimmed.startsWith("#");
    });
    if (!remaining) {
      lines.splice(0, block.end + 1);
      if (lines[0] === "" || lines[0] === "\r") lines.shift();
    }
  }
  return lines.join("\n");
}

export function serializeFrontmatter(fm: KitFrontmatter, body: string): string {
  const lines = ["---"];
  for (const [key, value] of Object.entries(fm)) {
    if (value === undefined) continue;
    lines.push(`${key}: ${formatYamlValue(value)}`);
  }
  lines.push("---", "");
  return `${lines.join("\n")}${body.replace(/^\n/, "")}`;
}

function formatYamlValue(value: string | number | boolean): string {
  if (typeof value === "string") {
    if (value.includes(":") || value.includes("#") || value.includes("\n")) {
      return JSON.stringify(value);
    }
    return value;
  }
  return String(value);
}
