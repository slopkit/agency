/**
 * Stands in for `@slopkit/chat/cards`, which Rig"s session page serves at run
 * time: enough of it to render a card to text in a test.
 */
type Node = { type: unknown; props: Record<string, unknown>; children: unknown[] };
type Renderer = (props: { tool: unknown }) => unknown;
type Rec = Record<string, unknown>;

export const registered = new Map<string, Renderer>();
export let session: Rec = {};
export function setSession(next: Rec): void {
  session = next;
}

export const Fragment = "fragment";
export function createElement(type: unknown, props: Rec | null, ...children: unknown[]): Node {
  return { type, props: props ?? {}, children };
}
export function registerTool(name: string, renderers: { single: Renderer }): void {
  registered.set(name, renderers.single);
}

/** What a reader sees of an element: its text, with links as `[text](href)`. */
export function textOf(node: unknown): string {
  if (Array.isArray(node)) return node.map(textOf).filter(Boolean).join(" ");
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node !== "object") return String(node);
  const { type, props, children } = node as Node;
  if (typeof type === "function") {
    return textOf((type as (p: Rec) => unknown)({ ...props, children }));
  }
  return textOf(children);
}

export function cardText(name: string, input: Rec, result: Rec): string {
  const card = registered.get(name);
  if (!card) throw new Error(`no card for ${name}`);
  return textOf(card({ tool: { name, status: "done", input, output: JSON.stringify(result) } }));
}

const anchor = (href: unknown, label: unknown) => `[${textOf(label)}](${String(href)})`;

export function Card(props: Rec): unknown {
  const link = props.link as { href: string; label: unknown } | undefined;
  return [
    link ? anchor(link.href, link.label) : props.target,
    props.chips,
    props.error ? `error: ${String(props.error)}` : null,
    props.children,
  ];
}
export const Chip = (p: Rec): unknown => p.children;
export const Meta = (p: Rec): unknown => p.children;
export const MetaPair = (p: Rec): unknown => [p.k, p.v];
export const MarkdownBody = (p: Rec): unknown => [p.text, p.after];
export const ShaChip = (p: Rec): unknown =>
  p.href ? anchor(p.href, String(p.sha).slice(0, 7)) : String(p.sha).slice(0, 7);
export const fileRow = (_session: unknown, path: string) => ({ path });
export const FileList = (p: Rec): unknown => (p.rows as { path: string }[]).map((r) => r.path);
export const FilesSummary = (p: Rec): unknown =>
  plural((p.rows as unknown[]).length, "file", "files");

const icon = (): null => null;
export {
  icon as IconComment,
  icon as IconCommit,
  icon as IconMerge,
  icon as IconNote,
  icon as IconPlan,
  icon as IconQuestion,
  icon as IconTag,
};

export const useToolEnv = (): Rec => session;
export const asRecord = (v: unknown): Rec | undefined =>
  v && typeof v === "object" && !Array.isArray(v) ? (v as Rec) : undefined;
export const str = (v: unknown): string | undefined =>
  typeof v === "string" && v.trim() ? v : undefined;
export const num = (v: unknown): number | undefined =>
  typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : undefined;
export const strings = (v: unknown): string[] =>
  Array.isArray(v) ? v.filter((s): s is string => typeof s === "string") : [];
export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
export const inputOf = (tool: { input: Rec }): Rec => tool.input;
export const resultOf = (tool: { output: string }): Rec => JSON.parse(tool.output) as Rec;
export const resultError = (result: Rec): string | undefined => str(result.error);
