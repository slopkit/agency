// @ts-nocheck -- the types of `@slopkit/chat/cards` are not installed here; Rig serves the module.
/**
 * How Agency's tools look on a session page: the comment, the draft's files or
 * the labels a call was made with, instead of the tool's name alone. The layers
 * that bring the tools name this module in `chatModules`; Rig compiles it and
 * loads it in the page.
 */
/** @jsxRuntime classic */
/** @jsx createElement */
/** @jsxFrag Fragment */
/* oxlint-disable no-unused-vars -- JSX compiles to `createElement` and `Fragment` */
/* oxlint-disable typescript/no-redundant-type-constituents -- the kit's types are not installed here */
import {
  asRecord,
  Card,
  Chip,
  createElement,
  FileList,
  fileRow,
  FilesSummary,
  Fragment,
  IconComment,
  IconCommit,
  IconMerge,
  IconNote,
  IconPlan,
  IconQuestion,
  IconTag,
  inputOf,
  MarkdownBody,
  Meta,
  MetaPair,
  num,
  plural,
  registerTool,
  resultError,
  resultOf,
  ShaChip,
  str,
  strings,
  useToolEnv,
  type SessionInfo,
  type ToolLink,
  type ToolSingleProps,
} from "@slopkit/chat/cards";

const IconSplitPlans = (p: { class?: string }) => (
  <svg
    width={16}
    height={16}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={1.7}
    strokeLinecap="round"
    strokeLinejoin="round"
    className={p.class}
  >
    <path d="M5 5h5v14H5zM14 5h5v5h-5zM14 14h5v5h-5z" />
  </svg>
);

function contextValue(session: SessionInfo | undefined, key: string): string | undefined {
  const pair = session?.context?.find(([name]) => name === key);
  return pair ? str(pair[1]) : undefined;
}

/** The repository's web URL, from the session or its CI context. */
function projectUrl(session: SessionInfo | undefined): string | undefined {
  const href = str(session?.repoHref);
  if (href) return href.replace(/\/+$/, "");
  const ci = contextValue(session, "CI_PROJECT_URL");
  if (ci) return ci.replace(/\/+$/, "");
  const server = contextValue(session, "CI_SERVER_URL");
  const path = contextValue(session, "CI_PROJECT_PATH") ?? str(session?.repo);
  if (server && path && !/^https?:/.test(path)) {
    return `${server.replace(/\/+$/, "")}/${path.replace(/^\/+/, "")}`;
  }
  if (path && /^https?:\/\//.test(path)) return path.replace(/\/+$/, "");
  return undefined;
}

/** The merge request this session works on, when its context names one. */
function sessionMrIid(session: SessionInfo | undefined): number | undefined {
  return num(contextValue(session, "CI_MERGE_REQUEST_IID"));
}

function mrUrl(
  session: SessionInfo | undefined,
  iid: number | undefined,
): string | undefined {
  const base = projectUrl(session);
  return base && iid ? `${base}/-/merge_requests/${iid}` : undefined;
}

const LABEL_TONES: Record<string, string> = {
  "in-review": "blue",
  review: "blue",
  "ready-for-review": "blue",
  "changes-requested": "orange",
  "needs-changes": "orange",
  approved: "green",
  "deploy-approved": "green",
  merged: "green",
  done: "green",
  question: "purple",
  "needs-human": "purple",
  blocked: "red",
  failed: "red",
  "in-progress": "teal",
  doing: "teal",
  draft: "gray",
};
const TONE_CYCLE = ["blue", "teal", "orange", "purple", "green", "red"];

function toneOf(value: string): string {
  const known = LABEL_TONES[value.toLowerCase()];
  if (known) return known;
  let hash = 0;
  for (const char of value) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return TONE_CYCLE[hash % TONE_CYCLE.length];
}

/** A GitLab scoped label: the scope and the value in two segments. */
function ScopedLabel({ label }: { label: string }) {
  const at = label.lastIndexOf("::");
  if (at === -1) {
    return (
      <span className="slabel" data-tone={toneOf(label)}>
        <span className="lv">{label}</span>
      </span>
    );
  }
  const scope = label.slice(0, at);
  const value = label.slice(at + 2);
  return (
    <span className="slabel" data-tone={toneOf(value)} title={label}>
      <span className="ls">{scope}</span>
      <span className="lv">{value}</span>
    </span>
  );
}

/** The MR or PR number at the end of a link to one. */
function iidFromUrl(url: string | undefined): number | undefined {
  const match = url?.match(/\/(?:merge_requests|pull)\/(\d+)/);
  return match ? Number(match[1]) : undefined;
}

function scoped(value: string, scope = "status"): string {
  return value.includes("::") ? value : `${scope}::${value}`;
}

/**
 * `!42`, linked. The tool's own URL wins (agency returns `webUrl`, `noteUrl`);
 * without one the link is rebuilt from the session's project, if it knows it.
 */
function mrLink(
  session: SessionInfo | undefined,
  iid: number | undefined,
  label: ToolLink["label"],
  suffix = "",
  url?: string,
): ToolLink | undefined {
  if (url) return { href: url, label };
  const href = mrUrl(session, iid);
  return href ? { href: href + suffix, label } : undefined;
}

function MrCommentCard({ tool }: ToolSingleProps) {
  const session = useToolEnv();
  const input = inputOf(tool);
  const result = resultOf(tool);
  const iid = num(result.mrIid) || num(input.mrIid) || sessionMrIid(session);
  const noteId = num(result.noteId);
  const commit = str(result.commitSha);
  const body = str(input.body) ?? "";
  const images = Array.isArray(input.images) ? input.images : [];
  const label = commit
    ? `commit ${commit.slice(0, 7)}`
    : iid
      ? `!${iid}${noteId ? ` · note ${noteId}` : ""}`
      : undefined;
  const commitUrl = str(result.commitUrl);
  const link = commit
    ? commitUrl
      ? { href: commitUrl, label: label ?? "" }
      : undefined
    : iid
      ? mrLink(
          session,
          iid,
          label,
          noteId ? `#note_${noteId}` : "",
          str(result.noteUrl) ?? str(result.webUrl),
        )
      : undefined;
  const shotList = images.length > 0 ? (
        <ul className="sheet-shots" aria-label="Images">
          {images.map((image, index) => {
            const rec = asRecord(image);
            const path = str(rec?.path) ?? "";
            const caption = str(rec?.caption);
            return (
              <li key={index} title={path}>
                <IconNote />
                <span>{caption ?? path.split("/").pop()}</span>
              </li>
            );
          })}
        </ul>
      ) : null;
  return (
    <Card
      tool={tool}
      icon={IconComment}
      target={link ? undefined : label}
      link={link}
      chips={result.posted === true ? <Chip tone="ok">posted</Chip> : null}
      error={resultError(result)}
    >
      {body ? (
        <MarkdownBody text={body} after={shotList} />
      ) : (
        shotList
      )}
    </Card>
  );
}

const SECTIONS = ["plan", "execution", "body"];

function MrDescriptionCard({ tool }: ToolSingleProps) {
  const session = useToolEnv();
  const input = inputOf(tool);
  const result = resultOf(tool);
  const iid =
    num(input.mrIid) || iidFromUrl(str(result.webUrl)) || sessionMrIid(session);
  const section = str(result.section) ?? str(input.section) ?? "";
  const markdown = str(input.markdown) ?? str(input.description) ?? "";
  const label = iid ? `!${iid}${section ? ` · ${section}` : ""}` : section || "description";
  const link = mrLink(session, iid, label, "", str(result.webUrl));
  const characters = num(result.characters);
  return (
    <Card
      tool={tool}
      icon={IconPlan}
      target={link ? undefined : label}
      link={link}
      chips={result.updated === true ? <Chip tone="ok">updated</Chip> : null}
      error={resultError(result)}
    >
      {section ? (
        <Meta>
          <span className="sections" aria-label={`Section replaced: ${section}`}>
            {(SECTIONS.includes(section) ? SECTIONS : [section]).map((name) => (
              <span key={name} data-on={name === section ? "" : undefined}>
                {name}
              </span>
            ))}
          </span>
          {characters !== undefined ? (
            <span className="sp">description now {characters.toLocaleString("en")} chars</span>
          ) : null}
        </Meta>
      ) : null}
      {markdown ? <MarkdownBody text={markdown} /> : null}
    </Card>
  );
}

function MrOpenDraftCard({ tool }: ToolSingleProps) {
  const session = useToolEnv();
  const input = inputOf(tool);
  const result = resultOf(tool);
  const iid = num(result.mrIid);
  const title = str(input.title) ?? str(input.slug) ?? "";
  const webUrl = str(result.webUrl) ?? str(result.web_url);
  const label = iid ? `!${iid} ${title}`.trim() : title;
  const link = webUrl ? { href: webUrl, label } : mrLink(session, iid, label);
  const branch = str(result.sourceBranch) ?? str(input.sourceBranch);
  const paths = [...strings(input.paths)];
  const plan = str(input.planPath);
  if (plan && !paths.includes(plan)) paths.unshift(plan);
  const rows = paths.map((path) => fileRow(session, path));
  const description = str(input.description) ?? "";
  return (
    <Card
      tool={tool}
      icon={IconMerge}
      target={link ? undefined : label}
      link={link}
      chips={<Chip>{input.preview === true ? "preview" : "draft"}</Chip>}
      error={resultError(result)}
    >
      <Meta>
        {str(input.kind) ? <MetaPair k="kind" v={str(input.kind)} /> : null}
        {branch ? <MetaPair k="branch" v={branch} /> : null}
        <FilesSummary rows={rows} />
      </Meta>
      <FileList rows={rows} label="Files" />
      {description ? <MarkdownBody text={description} more="Show description" /> : null}
    </Card>
  );
}

function MrSetStatusCard({ tool }: ToolSingleProps) {
  const session = useToolEnv();
  const input = inputOf(tool);
  const result = resultOf(tool);
  const iid =
    num(input.mrIid) || iidFromUrl(str(result.webUrl)) || sessionMrIid(session);
  const from = str(result.from);
  const to = str(result.to) ?? str(input.to);
  const link = mrLink(session, iid, iid ? `!${iid}` : "merge request", "", str(result.webUrl));
  return (
    <Card
      tool={tool}
      icon={IconTag}
      target={link ? undefined : iid ? `!${iid}` : undefined}
      link={link}
      error={resultError(result)}
    >
      <div className="sheet-flow">
        {from ? (
          <>
            <ScopedLabel label={scoped(from)} />
            <span className="arrow" aria-label="to">
              →
            </span>
          </>
        ) : null}
        {to ? <ScopedLabel label={scoped(to)} /> : null}
      </div>
    </Card>
  );
}

function MrMergeCard({ tool }: ToolSingleProps) {
  const session = useToolEnv();
  const input = inputOf(tool);
  const result = resultOf(tool);
  const iid =
    num(input.mrIid) || iidFromUrl(str(result.webUrl)) || sessionMrIid(session);
  const webUrl = str(result.webUrl) ?? str(result.web_url);
  const label = iid ? `!${iid}` : "merge request";
  const link = webUrl ? { href: webUrl, label } : mrLink(session, iid, label);
  const merged = result.merged === true;
  const reason = str(result.reason) ?? str(result.state);
  return (
    <Card
      tool={tool}
      icon={IconMerge}
      target={link ? undefined : label}
      link={link}
      chips={
        merged ? (
          <Chip tone="ok">merged</Chip>
        ) : result.merged === false ? (
          <Chip tone="err">not merged</Chip>
        ) : null
      }
      error={resultError(result)}
    >
      {reason ? (
        <Meta>
          <MetaPair k={merged ? "note" : "reason"} v={reason.replace(/_/g, " ")} />
        </Meta>
      ) : null}
    </Card>
  );
}

function MrAskHumanCard({ tool }: ToolSingleProps) {
  const session = useToolEnv();
  const input = inputOf(tool);
  const result = resultOf(tool);
  const iid = num(result.mrIid) || num(input.mrIid) || sessionMrIid(session);
  const noteId = num(result.noteId);
  const link = mrLink(
    session,
    iid,
    `!${iid}`,
    noteId ? `#note_${noteId}` : "",
    str(result.noteUrl) ?? str(result.webUrl),
  );
  const label = str(result.label);
  return (
    <Card
      tool={tool}
      icon={IconQuestion}
      target={link ? undefined : iid ? `!${iid}` : undefined}
      link={link}
      error={resultError(result)}
    >
      {str(input.question) ? <MarkdownBody text={str(input.question) ?? ""} /> : null}
      {label || result.asked === true ? (
        <div className="sheet-meta sheet-meta-foot">
          {label ? <ScopedLabel label={label} /> : null}
          <span className="sp">{result.asked === true ? "waiting for a reply" : ""}</span>
        </div>
      ) : null}
    </Card>
  );
}

function MrRetypeCard({ tool }: ToolSingleProps) {
  const session = useToolEnv();
  const input = inputOf(tool);
  const result = resultOf(tool);
  const iid =
    num(input.mrIid) || iidFromUrl(str(result.webUrl)) || sessionMrIid(session);
  const link = mrLink(session, iid, iid ? `!${iid}` : "merge request", "", str(result.webUrl));
  const from = str(result.from);
  const to = str(input.kind) ?? str(input.to) ?? str(result.to);
  return (
    <Card
      tool={tool}
      icon={IconTag}
      target={link ? undefined : iid ? `!${iid}` : undefined}
      link={link}
      error={resultError(result)}
    >
      <div className="sheet-flow">
        {from ? (
          <>
            <ScopedLabel label={scoped(from, "kit")} />
            <span className="arrow">→</span>
          </>
        ) : null}
        {to ? <ScopedLabel label={scoped(to, "kit")} /> : null}
      </div>
    </Card>
  );
}

function MrAnnounceCard({ tool }: ToolSingleProps) {
  const input = inputOf(tool);
  const result = resultOf(tool);
  const text = str(input.body) ?? str(input.message) ?? str(input.text) ?? "";
  return (
    <Card tool={tool} icon={IconComment} error={resultError(result)}>
      {text ? <MarkdownBody text={text} /> : null}
    </Card>
  );
}

function GitPushCard({ tool }: ToolSingleProps) {
  const session = useToolEnv();
  const input = inputOf(tool);
  const result = resultOf(tool);
  const branch = str(input.branch) ?? str(result.branch) ?? session?.branch;
  const sha = str(result.sha) ?? str(result.commitSha);
  const message = str(input.commitMessage) ?? "";
  const [subject, ...rest] = message.split("\n");
  const bodyText = rest.join("\n").trim();
  const rows = [
    ...strings(input.paths).map((path) => fileRow(session, path)),
    ...strings(input.removals).map((path) => fileRow(session, path, true)),
  ];
  const branchUrl = str(result.branchUrl);
  return (
    <Card
      tool={tool}
      icon={IconCommit}
      target={branchUrl ? undefined : branch}
      link={branchUrl && branch ? { href: branchUrl, label: branch } : undefined}
      chips={sha ? <ShaChip sha={sha} href={str(result.commitUrl)} /> : null}
      error={resultError(result)}
    >
      {message ? (
        <div className="sheet-commit">
          <b>{subject}</b>
          {bodyText ? `\n\n${bodyText}` : null}
        </div>
      ) : null}
      <FileList rows={rows} label="Files" />
    </Card>
  );
}

type PlanItem = { kind: string; slug: string; title: string; parentSlug?: string };

function SplitPlansCard({ tool }: ToolSingleProps) {
  const input = inputOf(tool);
  const result = resultOf(tool);
  const items: PlanItem[] = (Array.isArray(input.items) ? input.items : [])
    .map((item) => asRecord(item))
    .filter((item): item is Record<string, unknown> => Boolean(item))
    .map((item) => ({
      kind: str(item.kind) ?? "",
      slug: str(item.slug) ?? "",
      title: str(item.title) ?? "",
      parentSlug: str(item.parentSlug),
    }));
  const depth = (item: PlanItem): number => {
    let level = 0;
    let parent = item.parentSlug;
    const seen = new Set<string>();
    while (parent && !seen.has(parent) && level < 4) {
      seen.add(parent);
      level += 1;
      parent = items.find((other) => other.slug === parent)?.parentSlug;
    }
    return level;
  };
  const spec = str(input.specSlug);
  const count = plural(items.length, "plan", "plans");
  return (
    <Card
      tool={tool}
      icon={IconSplitPlans}
      target={spec ? `${spec} → ${count}` : count}
      chips={result.committed === true ? <Chip tone="ok">committed</Chip> : null}
      error={resultError(result)}
    >
      <ul className="sheet-tree">
        {items.map((item) => (
          <li key={item.slug} style={{ "--depth": depth(item) } as object}>
            <span className="k">{item.kind}</span>
            <span className="t" title={item.slug}>
              <b>{item.title}</b> · {item.slug}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

const CARDS = {
  mr_comment: MrCommentCard,
  mr_update_description: MrDescriptionCard,
  mr_open_draft: MrOpenDraftCard,
  mr_set_status: MrSetStatusCard,
  mr_merge: MrMergeCard,
  mr_ask_human: MrAskHumanCard,
  mr_retype: MrRetypeCard,
  mr_announce: MrAnnounceCard,
  git_push_branch: GitPushCard,
  spec_split_to_plans: SplitPlansCard,
};

for (const [name, single] of Object.entries(CARDS)) registerTool(name, { single });
