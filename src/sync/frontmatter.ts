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
};

const FRONTMATTER_RE = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/;

function parseScalar(raw: string): string | number | boolean {
  const value = raw.trim();
  if (value === "true") return true;
  if (value === "false") return false;
  if (/^-?\d+$/.test(value)) return Number(value);
  if (
    (value.startsWith('"') && value.endsWith('"')) ||
    (value.startsWith("'") && value.endsWith("'"))
  ) {
    return value.slice(1, -1);
  }
  return value;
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
