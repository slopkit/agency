/**
 * SlopKit relay console — app shell and inbox.
 *
 * No build step: this file is served as a module and imports nothing. The
 * console is small enough that a bundler would be more toolchain than product;
 * every screen is a render function over data the relay already computed.
 */

import { renderAdmin, renderPending, renderSettings } from "./hosted-views.js";

const state = {
  /** @type {{ id: number, username: string } | null} */
  user: null,
  /** @type {{ needs: any[], flight: any[], quiet: any[], counts: any } | null} */
  inbox: null,
  /** @type {Array<{ id: number, path: string, name: string }>} */
  projects: [],
  /**
   * What the rail has selected.
   * @type {{ kind: "all" } | { kind: "group", path: string } | { kind: "project", id: number }}
   */
  selection: { kind: "all" },
  /** Groups the person collapsed; everything starts expanded (one level). */
  /** @type {Set<string>} */
  collapsed: new Set(),
  /** @type {Array<any>} */
  specs: [],
  /** @type {number | undefined} */
  probed: undefined,
  /** @type {any} */
  spec: null,
  /** The signed-in person's hosted accounts; null on a relay that is not hosted. */
  /** @type {any} */
  hosted: null,
  /** @type {any} */
  hostedAdmin: null,
  /** @type {{ name: "inbox" | "specs" | "spec" | "task" | "admin" | "settings" | "pending", projectId?: number, slug?: string, iid?: number }} */
  view: { name: "inbox" },
  /** @type {any} */
  task: null,
  /** The open task's diff: `files` once loaded, `null` while it loads. */
  /** @type {{ key: string, files: any[] | null, error?: string } | null} */
  diff: null,
  /** The last task action's answer, shown under the buttons. */
  /** @type {string | null} */
  notice: null,
  loading: true,
  /** @type {string | null} */
  error: null,
  /** @type {string | null} */
  updatedAt: null,
};

function parseRoute() {
  const hash = location.hash.replace(/^#\/?/, "");
  const parts = hash.split("/").filter(Boolean);
  if (parts[0] === "task" && parts[1] && parts[2]) {
    return {
      name: "task",
      projectId: Number(parts[1]),
      iid: Number(parts[2]),
    };
  }
  if (parts[0] === "specs" && parts[1] && parts[2]) {
    return { name: "spec", projectId: Number(parts[1]), slug: parts[2] };
  }
  if (parts[0] === "specs") return { name: "specs" };
  if (parts[0] === "admin") return { name: "admin" };
  if (parts[0] === "settings") return { name: "settings" };
  if (parts[0] === "pending") return { name: "pending" };
  return { name: "inbox" };
}

const root = document.getElementById("root");
let refreshing = null;

/* ── helpers ───────────────────────────────────────────────────────────── */

function esc(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** The signed-in forge's words: GitLab's `!12` MR, GitHub's `#12` PR. */
const FORGE_WORDS = {
  gitlab: { name: "GitLab", ref: "!", change: "MR" },
  github: { name: "GitHub", ref: "#", change: "PR" },
};

function words() {
  return FORGE_WORDS[state.forge] || FORGE_WORDS.gitlab;
}

/** A change reference as people write it on this forge (`!12`, `#12`). */
function ref(number) {
  return `${words().ref}${number}`;
}

/** A label as the forge shows it: GitHub stores `kit::task` as `kit:task`. */
function labelText(label) {
  return state.forge === "github" ? label.replace("::", ":") : label;
}

function labelRow(labels) {
  if (!labels || labels.length === 0) return "";
  return `<p class="meta labels">${labels
    .map((label) => `<span class="chip mono">${esc(labelText(label))}</span>`)
    .join("")}</p>`;
}

async function pull(url) {
  const res = await fetch(url, {
    headers: { accept: "application/json" },
    credentials: "same-origin",
  });
  if (res.status === 401) {
    const body = await res.json().catch(() => ({}));
    if (body.forge) state.forge = body.forge;
    const error = new Error("unauthorized");
    error.status = 401;
    throw error;
  }
  if (!res.ok) throw new Error(`request failed: ${res.status}`);
  return await res.json();
}

const ICONS = {
  inbox:
    '<path d="M3 12h5l2 3h4l2-3h5"/><path d="M5 5h14l2 7v7H3v-7l2-7Z"/>',
  specs: '<path d="M4 6h16M4 12h16M4 18h10"/>',
  activity: '<path d="M3 17l5-5 4 3 4-6 5 4"/><path d="M3 21h18"/>',
  sessions: '<rect x="3" y="4" width="18" height="14" rx="2"/><path d="M7 21h10"/>',
  alert: '<circle cx="12" cy="12" r="9"/><path d="M12 8v4M12 16h.01"/>',
  message: '<path d="M21 15a2 2 0 0 1-2 2H8l-4 4V5a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2Z"/>',
  merge: '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="12" r="2.5"/><path d="M6 8.5v7M8.5 6H15a3 3 0 0 1 3 3v.5"/>',
  bolt: '<path d="M13 2 4 14h6l-1 8 9-12h-6z"/>',
  pause: '<path d="M12 3v6M12 15v6"/><circle cx="12" cy="12" r="3"/>',
  check: '<path d="m4 12 5 5L20 6"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  layers: '<path d="M12 3 3 8l9 5 9-5-9-5Z"/><path d="M3 13l9 5 9-5"/>',
};

function icon(name, cls = "icon") {
  return `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${
    ICONS[name] || ""
  }</svg>`;
}

function roundsPips(rounds, budget = 5) {
  if (rounds == null) return "";
  const cap = Math.max(1, budget || 5);
  const filled = Math.max(0, Math.min(cap, rounds));
  const pips = Array.from(
    { length: cap },
    (_, i) => `<i class="${i < filled ? "on" : ""}"></i>`,
  ).join("");
  const attrs = filled >= cap
    ? ' data-full="true"'
    : filled >= cap - 1
    ? ' data-hot="true"'
    : "";
  return `<span class="rounds"${attrs} aria-label="${filled} of ${cap} rounds">${pips}<span class="rounds-label">${filled}/${cap}</span></span>`;
}

function toneOf(item) {
  if (item.tone && item.tone !== "unknown") return item.tone;
  return "plan";
}

function statusChip(item) {
  const tone = toneOf(item);
  return `<span class="chip chip--${tone}"><span class="dot"></span>${esc(
    titleStatus(item.statusText),
  )}</span>`;
}

function clock(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

const STATUS_LABELS = {
  draft: "Draft",
  ready: "Ready",
  "in-progress": "In progress",
  "ready-for-review": "Ready for review",
  "changes-requested": "Changes requested",
  approved: "Approved",
  testing: "Testing",
  "deploy-approved": "Deploy approved",
  blocked: "Blocked",
};

function titleStatus(text) {
  const raw = String(text || "").trim();
  if (!raw || raw === "no status") return "No status";
  return STATUS_LABELS[raw] ?? raw;
}

function markFor(item) {
  if (item.status === "status::blocked") return icon("alert");
  if (item.kind === "docs") return icon("message");
  if (item.status === "status::deploy-approved") return icon("merge");
  if (item.bucket === "flight") return icon("bolt");
  if (item.status === "status::in-progress") return icon("pause");
  return icon("check");
}

/** `slopkit/agency` → `slopkit`; a project at the root has no group. */
function groupOf(path) {
  const parts = String(path || "").split("/");
  return parts.length > 1 ? parts.slice(0, -1).join("/") : "";
}

function groups() {
  const out = new Map();
  for (const project of state.projects) {
    const group = groupOf(project.path);
    if (!out.has(group)) out.set(group, []);
    out.get(group).push(project);
  }
  return [...out.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

/** The project ids the current selection covers. */
function selectedProjectIds() {
  if (state.selection.kind === "project") return [state.selection.id];
  if (state.selection.kind === "group") {
    return groups()
      .find(([group]) => group === state.selection.path)?.[1]
      .map((project) => project.id) ?? [];
  }
  return state.projects.map((project) => project.id);
}

function inScope(projectId) {
  if (state.selection.kind === "all") return true;
  return selectedProjectIds().includes(projectId);
}

function visible(item) {
  return inScope(item.projectId);
}

function scopeLabel() {
  if (state.selection.kind === "project") {
    return state.projects.find((p) => p.id === state.selection.id)?.path ||
      "Project";
  }
  if (state.selection.kind === "group") return state.selection.path || "Group";
  return "All projects";
}

function items(key) {
  return (state.inbox?.[key] || []).filter(visible);
}

const TONE_CHIPS = {
  plan: "chip--plan",
  build: "chip--build",
  review: "chip--review",
  ship: "chip--ship",
  blocked: "chip--blocked",
  unknown: "chip--plan",
};

function statusChipFrom(text, tone) {
  const label = STATUS_LABELS[text] ?? (text || "No status");
  return `<span class="chip ${TONE_CHIPS[tone] || "chip--plan"}"><span class="dot"></span>${esc(label)}</span>`;
}

function taskRow(task, index, projectId) {
  const state = task.session && task.session.status === "running"
    ? "live"
    : task.status === "status::blocked"
    ? "blocked"
    : "";
  const chip = task.state === "merged"
    ? '<span class="chip chip--done"><span class="dot"></span>Merged</span>'
    : statusChipFrom(
      task.statusText === "not linked" ? "" : task.statusText,
      task.tone,
    );
  const sub = [
    chip,
    task.mrIid ? `<span class="mono">${esc(ref(task.mrIid))}</span>` : "",
    task.session
      ? `<span class="agent">${
        task.session.status === "running" ? '<span class="pulse"></span>' : ""
      }${esc(task.session.role)} · ${esc(task.session.status)}</span>`
      : "",
    !task.mrIid ? `<span class="dim">no ${words().change} recorded</span>` : "",
  ].filter(Boolean).join("");
  const href = projectId && task.mrIid
    ? `#/task/${esc(projectId)}/${esc(task.mrIid)}`
    : task.url
    ? esc(task.url)
    : "#";
  return `<a class="task-row" href="${href}" data-state="${state}">
    <span class="row-index">${esc(index)}</span>
    <span class="row-body">
      <span class="row-title">${esc(task.title)}</span>
      <span class="row-sub">${sub}</span>
    </span>
    <span class="row-tail"><span class="row-next dim">${
    task.statusText === "not linked" ? "not linked" : ""
  }</span></span>
  </a>`;
}

function epicGroup(epic, index, projectId) {
  const tasks = epic.tasks.map((task, i) =>
    taskRow(task, `${index}.${i + 1}`, projectId)
  ).join("");
  return `<div class="epic" data-open="true">
    <button class="epic-head" type="button">
      <span class="caret">${icon("chevron")}</span>
      <span class="epic-title">
        <b>${esc(epic.title)}</b>
        <span><span class="mono">${esc(epic.slug)}</span>${epic.mrIid ? ` · <span class="mono">${esc(ref(epic.mrIid))}</span>` : ""} · ${epic.merged} of ${epic.total} merged</span>
      </span>
      <span class="epic-tail">${statusChipFrom(epic.statusText === "not linked" ? "" : epic.statusText, epic.tone)}</span>
    </button>
    <div class="tasks">${tasks}</div>
  </div>`;
}

function progressRail(counts) {
  const merged = Math.max(0, counts.merged);
  const active = Math.max(0, counts.active);
  const blocked = Math.max(0, counts.blocked);
  const rest = Math.max(0, counts.total - merged - active - blocked);
  const seg = (n, cls) => `<i class="${cls}"></i>`.repeat(n);
  return `<div class="progress" role="img" aria-label="${counts.merged} merged, ${counts.active} active, ${counts.blocked} blocked, of ${counts.total}">${
    seg(merged, "m") + seg(active, "a") + seg(blocked, "b") + seg(rest, "")
  }</div>`;
}

/* ── views ─────────────────────────────────────────────────────────────── */

function renderLogin() {
  return `<div class="login">
    <div class="login-card">
      <p class="eyebrow">${icon("bolt")} SlopKit · relay</p>
      <h1>What the agents are doing, and what needs you.</h1>
      <p>Sign in with ${words().name}. You see exactly the projects your account can see, and your
      comments post as you.</p>
      <a class="btn btn--primary" href="/auth/login">Sign in with ${words().name}</a>
      <p class="login-note">The relay's webhooks and health endpoint are unaffected.</p>
    </div>
  </div>`;
}

function card(item) {
  const tone = item.bucket === "needs"
    ? (item.severity === 0 ? "blocked" : "attention")
    : "";
  const session = item.session
    ? `<span class="agent">${
      item.session.status === "running"
        ? '<span class="pulse"></span>'
        : ""
    }${esc(item.session.role)} · ${esc(item.session.status)}</span>`
    : "";
  return `<a class="card" href="#/task/${esc(item.projectId)}/${esc(item.iid)}"${
    tone ? ` data-tone="${tone}"` : ""
  }>
    <span class="card-mark">${markFor(item)}</span>
    <div class="card-body">
      <div class="card-kicker">
        <span>${esc(item.projectPath)}</span><span class="dim">·</span>
        <span>${esc(ref(item.iid))}</span><span class="dim">·</span>
        <span>${esc(item.kind)}</span>
      </div>
      <span class="card-title">${esc(item.title)}</span>
      <p class="card-why">${esc(item.reason)}</p>
      <div class="card-foot">
        ${statusChip(item)}
        ${roundsPips(item.rounds, item.roundBudget)}
        ${session}
        ${item.nextAction ? `<span class="dim">next: ${esc(item.nextAction)}</span>` : ""}
      </div>
    </div>
    <div class="card-actions"><span class="btn btn--sm btn--quiet">Open</span></div>
  </a>`;
}

function band(key, title) {
  const list = items(key);
  if (!list.length) return "";
  const body = key === "quiet"
    ? `<div class="stack quiet">${list.map(card).join("")}</div>`
    : `<div class="stack">${list.map(card).join("")}</div>`;
  return `<div class="section-head"><h2>${esc(title)}</h2><span class="mono dim">${list.length}</span></div>${body}`;
}

function summary() {
  const counts = state.inbox?.counts || { needs: 0, flight: 0, quiet: 0, projects: 0 };
  const needs = items("needs").length;
  const flight = items("flight").length;
  const quiet = items("quiet").length;
  return `<div class="summary">
    <div class="stat" data-tone="attention"><b>${needs}</b><span>need you</span></div>
    <div class="stat" data-tone="live"><b>${flight}</b><span>in flight</span></div>
    <div class="stat"><b>${quiet}</b><span>quiet</span></div>
    <div class="stat"><b>${state.projects.length || counts.projects}</b><span>projects</span></div>
  </div>`;
}

function aside() {
  const flight = items("flight");
  const sessions = flight.filter((i) => i.session).slice(0, 6);
  return `<aside class="aside">
    <div class="aside-block">
      <h2>Live now</h2>
      ${
    sessions.length
      ? sessions.map((i) =>
        `<div class="aside-row"><span class="pulse"></span><span class="grow">${esc(ref(i.iid))} · ${esc(i.session.role)}</span><span class="mono">${esc(i.projectPath.split("/").pop())}</span></div>`
      ).join("")
      : `<div class="aside-row"><span class="grow dim">No agent is running.</span></div>`
  }
    </div>
    <div class="aside-block">
      <h2>Scope</h2>
      <div class="aside-row"><span class="grow">Signed in as</span><span class="mono">${
    esc(state.user?.username || "")
  }</span></div>
      <div class="aside-row"><span class="grow">Visible projects</span><span class="mono">${
    state.projects.length
  }</span></div>
      <div class="aside-row"><span class="grow">Refreshed</span><span class="mono">${
    state.updatedAt ? clock(state.updatedAt) : "—"
  }</span></div>
      <button class="btn btn--sm btn--quiet" type="button" data-action="logout" style="margin-top:10px">Sign out</button>
    </div>
  </aside>`;
}

function renderSpecs() {
  if (!state.projects.length) {
    return `<div class="empty"><b>No projects.</b>Your ${words().name} account cannot see an enrolled project.</div>`;
  }
  if (!state.specs.length) {
    if (state.loading) {
      return `<div class="stack">${'<div class="skeleton"></div>'.repeat(3)}</div>`;
    }
    const looked = state.probed
      ? `the ${state.probed} busiest projects`
      : esc(scopeLabel());
    return `<div class="empty"><b>No specs in ${looked}.</b>
      A spec appears here once its <span class="mono">kit::spec</span> ${words().change} is merged. Pick a
      group or project in the rail to narrow it.</div>`;
  }
  return `<div class="section-head" style="margin-top:0">
      <h2>${esc(scopeLabel())}</h2>
      <span class="mono dim" style="margin-left:auto">${state.specs.length} specs</span>
    </div>
    <div class="spec-grid">${state.specs.map((spec) => `
      <a class="spec-card" href="#/specs/${spec.projectId ?? state.selection.id}/${spec.slug}">
        <span>
          <b>${esc(spec.title)}</b>
          <span class="mono">${esc(spec.projectPath ? `${spec.projectPath} · ` : "")}${esc(spec.slug)}</span>
        </span>
        <span class="row-tail">
          <span class="chip ${spec.counts.blocked ? "chip--blocked" : "chip--plan"}">
            <span class="dot"></span>${spec.counts.merged}/${spec.counts.total} merged
          </span>
          ${spec.counts.blocked ? `<span class="chip chip--blocked"><span class="dot"></span>${spec.counts.blocked} blocked</span>` : ""}
          ${spec.counts.active ? `<span class="chip chip--build"><span class="dot"></span>${spec.counts.active} in flight</span>` : ""}
        </span>
      </a>`).join("")}</div>`;
}

function renderSpec() {
  const spec = state.spec;
  if (!spec) {
    return state.loading
      ? `<div class="stack">${'<div class="skeleton"></div>'.repeat(3)}</div>`
      : `<div class="empty"><b>No such spec.</b>It may have moved or you may not see it.</div>`;
  }
  const projectId = state.view.projectId;
  const epics = spec.epics.map((epic, i) =>
    epicGroup(epic, i + 1, projectId)
  ).join("");
  const orphans = spec.orphans.length
    ? `<div class="section-head"><h2>Loose tasks</h2><span class="mono dim">${spec.orphans.length}</span></div>
       <div class="tree">${spec.orphans.map((task, i) => taskRow(task, `·${i + 1}`, projectId)).join("")}</div>`
    : "";
  return `<p class="eyebrow"><span class="chip chip--kind">spec</span><span class="mono">${esc(spec.path)}</span></p>
    <h1 class="title">${esc(spec.title)}</h1>
    <div class="meta">
      ${
    spec.url
      ? `<span>Spec ${words().change} <a href="${esc(spec.url)}" target="_blank" rel="noopener" class="mono">${esc(ref(spec.sourceMrIid))}</a></span><span class="dim">·</span>`
      : ""
  }
      <span>${spec.epics.length} epics · ${spec.counts.total} tasks</span>
    </div>
    <div class="summary">
      <div class="stat"><b>${spec.counts.merged}<span class="dim" style="font-size:14px"> / ${spec.counts.total}</span></b><span>tasks merged</span></div>
      <div class="stat" data-tone="live"><b>${spec.counts.active}</b><span>in flight</span></div>
      <div class="stat" data-tone="blocked"><b>${spec.counts.blocked}</b><span>blocked</span></div>
      <div class="stat"><b>${spec.epics.length}</b><span>epics</span></div>
    </div>
    ${progressRail(spec.counts)}
    <div class="section-head"><h2>Epics</h2><span class="mono dim" style="margin-left:auto">${spec.counts.total} tasks</span></div>
    <div class="tree">${epics || `<div class="empty"><b>No epics yet.</b>The scaffolder splits a merged spec into epics.</div>`}</div>
    ${orphans}`;
}

function noteEntry(entry) {
  if (entry.kind === "system") {
    return `<div class="system-note">
      <span class="mono">${esc(clock(entry.at))}</span>
      <span>${esc(entry.author)}</span>
      <span class="dim">${esc(entry.body)}</span>
    </div>`;
  }
  const initials = (entry.author || "?").slice(0, 2);
  return `<div class="note">
    <span class="avatar" data-role="${esc(entry.role || "you")}">${esc(initials)}</span>
    <div>
      <div class="note-head">
        <b>${esc(entry.author)}</b>
        ${entry.role ? `<span class="role">${esc(entry.role)}</span>` : ""}
        ${entry.agent ? `<span class="chip chip--kind">${esc(entry.username)}</span>` : ""}
        <span class="when mono">${esc(clock(entry.at))}</span>
      </div>
      <div class="note-body">${esc(entry.body)}</div>
    </div>
  </div>`;
}

const ACTION_LABELS = {
  "approve-design": "Approve design",
  "request-changes": "Request changes",
  unblock: "Unblock",
  merge: "Merge when green",
  stop: "Stop session",
};

function taskActions(task) {
  const ids = `data-project="${esc(task.projectId)}" data-iid="${esc(task.iid)}"`;
  const buttons = (task.actions || []).map((action) =>
    `<button class="btn btn--sm${action === "merge" ? " btn--primary" : ""}" type="button"
      data-task-action="${esc(action)}" ${ids}>${esc(ACTION_LABELS[action] || action)}</button>`
  ).join("");
  const open = state.diff && state.diff.key === `${task.projectId}!${task.iid}`;
  return `<div class="task-actions">${buttons}
      <button class="btn btn--quiet btn--sm" type="button" data-task-diff ${ids}
        aria-expanded="${open ? "true" : "false"}">${open ? "Hide diff" : "Diff"}</button>
      ${state.notice ? `<span class="hint">${esc(state.notice)}</span>` : ""}
    </div>${open ? renderDiff(state.diff) : ""}`;
}

function renderDiff(diff) {
  if (diff.error) return `<div class="banner">${esc(diff.error)}</div>`;
  if (!diff.files) return `<div class="skeleton"></div>`;
  if (!diff.files.length) return `<div class="empty">No changes.</div>`;
  return `<div class="diff">${diff.files.map((file) => {
    const name = file.renamedFile
      ? `${file.oldPath} → ${file.newPath}`
      : file.newPath;
    const tag = file.newFile ? "new" : file.deletedFile ? "deleted" : "";
    const lines = String(file.diff || "").split("\n").map((line) => {
      const kind = line.startsWith("@@") ? "hunk"
        : line.startsWith("+") ? "add"
        : line.startsWith("-") ? "del"
        : "ctx";
      return `<span class="diff-${kind}">${esc(line)}</span>`;
    }).join("\n");
    return `<details class="diff-file" open>
      <summary><span class="mono">${esc(name)}</span>${tag ? ` <span class="chip">${tag}</span>` : ""}</summary>
      <pre class="diff-body">${lines}</pre>
    </details>`;
  }).join("")}</div>`;
}

function renderTask() {
  const task = state.task;
  if (!task) {
    return state.loading
      ? `<div class="stack">${'<div class="skeleton"></div>'.repeat(3)}</div>`
      : `<div class="empty"><b>No such merge request.</b>It may have moved, or you may not see it.</div>`;
  }
  const budget = task.rounds >= task.roundBudget;
  const session = task.session
    ? `<span class="agent">${
      task.session.status === "running" ? '<span class="pulse"></span>' : ""
    }${esc(task.session.role)} · ${esc(task.session.status)}</span>`
    : "";
  const questionChip = task.question
    ? '<span class="chip" style="margin-left:auto"><span class="dot"></span>Needs a human</span>'
    : "";
  return `<p class="eyebrow">
      <span class="chip chip--kind">${esc(task.kind === "other" ? "mr" : task.kind)}</span>
      <span class="mono">${esc(ref(task.iid))}</span>
      <span class="dim">·</span>
      <span class="mono">${esc(task.branch)}</span>
    </p>
    <h1 class="title-sm">${esc(task.title)}</h1>
    <div class="meta">
      ${statusChipFrom(task.statusText, task.tone)}
      <span class="rounds"${budget ? ' data-full="true"' : ""}>${
    Array.from({ length: task.roundBudget }, (_, i) =>
      `<i class="${i < task.rounds ? "on" : ""}"></i>`
    ).join("")
  }<span class="rounds-label">${task.rounds}/${task.roundBudget} rounds</span></span>
      ${session}
      <span class="mono dim">into ${esc(task.targetBranch)}</span>
      ${task.draft ? '<span class="chip chip--plan"><span class="dot"></span>Draft</span>' : ""}
      ${questionChip}
    </div>
    ${labelRow(task.labels)}
    ${taskActions(task)}

    ${
    budget && task.state !== "merged"
      ? `<div class="banner" style="border-color:rgba(255,122,112,.35);background:var(--blocked-wash)">${icon("alert")}<span>The round budget is spent. An agent needs a human decision — reply on this ${words().change} to continue.</span></div>`
      : ""
  }

    <div class="section-head">
      <h2>Conversation</h2>
      <span class="mono dim">${task.counts.notes} notes · ${task.counts.system} activity</span>
      <a class="btn btn--quiet btn--sm" href="${esc(task.url)}" target="_blank" rel="noopener"
        style="margin-left:auto">Open in ${words().name} ↗</a>
    </div>
    <div class="thread">${
    task.conversation.length
      ? task.conversation.map(noteEntry).join("")
      : `<div class="empty">Nothing said yet.</div>`
  }</div>

    <form class="composer" data-task-reply data-project="${esc(task.projectId)}" data-iid="${esc(task.iid)}">
      <label class="sr-only" for="reply">Reply on ${esc(ref(task.iid))}</label>
      <textarea id="reply" name="body" placeholder="Reply on ${esc(ref(task.iid))} — @bot-developer wakes the developer."></textarea>
      <div class="composer-bar">
        <span class="hint">Markdown · posts as you</span>
        <span class="btns">
          <button class="btn btn--primary btn--sm" type="submit">Reply</button>
        </span>
      </div>
    </form>`;
}

function renderApp() {
  const needs = items("needs").length;
  const flight = items("flight").length;
  const viewProject = state.view.projectId;
  const projectName = viewProject == null
    ? scopeLabel()
    : state.projects.find((p) => p.id === viewProject)?.path || "Project";

  const flights = new Set((state.inbox?.flight || []).map((i) => i.projectId));
  const tree = groups().map(([group, projects]) => {
    const collapsed = state.collapsed.has(group);
    const selected = state.selection.kind === "group" &&
      state.selection.path === group;
    const live = projects.some((project) => flights.has(project.id));
    const rows = collapsed ? "" : projects.map((project) => {
      const pressed = state.selection.kind === "project" &&
        state.selection.id === project.id;
      const short = project.path.slice(group.length + 1);
      return `<button class="proj proj--child" type="button"
        data-scope="project" data-id="${project.id}"
        aria-pressed="${pressed}"${flights.has(project.id) ? ' data-live="true"' : ""}>
        <i></i>${esc(short)}</button>`;
    }).join("");
    return `<div class="group" data-open="${collapsed ? "false" : "true"}">
      <div class="group-row">
        <button class="group-toggle" type="button" data-toggle-group="${esc(group)}"
          aria-expanded="${collapsed ? "false" : "true"}"
          aria-label="${collapsed ? "Expand" : "Collapse"} ${esc(group)}">
          ${icon("chevron")}
        </button>
        <button class="proj proj--group" type="button" data-scope="group"
          data-path="${esc(group)}" aria-pressed="${selected}"
          ${live ? 'data-live="true"' : ""}>
          <i></i>${esc(group || "(root)")}
        </button>
      </div>
      <div class="group-children">${rows}</div>
    </div>`;
  }).join("");

  return `<div class="app">
    <nav class="rail" aria-label="Main">
      <div class="rail-brand"><b>SlopKit</b><span>relay</span></div>
      <a class="rail-item" href="#/inbox" ${state.view.name === "inbox" ? 'aria-current="page"' : ""}>${icon("inbox")} Inbox <span class="count chip chip--attention mono">${needs}</span></a>
      <a class="rail-item" href="#/specs" ${state.view.name === "specs" || state.view.name === "spec" ? 'aria-current="page"' : ""}>${icon("specs")} Specs</a>
      <span class="rail-item" aria-disabled="true">${icon("activity")} Activity <span class="soon">next</span></span>
      <span class="rail-item" aria-disabled="true">${icon("sessions")} Sessions <span class="soon">next</span></span>
      ${state.hosted ? `<a class="rail-item" href="#/settings" ${state.view.name === "settings" ? 'aria-current="page"' : ""}>${icon("sessions")} Settings</a>` : ""}
      ${state.hosted?.admin ? `<a class="rail-item" href="#/admin" ${state.view.name === "admin" ? 'aria-current="page"' : ""}>${icon("activity")} Admin</a>` : ""}
      <div class="rail-label">Projects</div>
      <div class="rail-projects">
        <button class="proj" type="button" data-scope="all" aria-pressed="${
    state.selection.kind === "all"
  }">${icon("layers")}All projects</button>
        ${tree}
      </div>
      <div class="rail-foot">
        <span class="avatar" data-role="you">${
    esc((state.user?.username || "??").slice(0, 2))
  }</span>
        <span>${esc(state.user?.username || "")}</span>
      </div>
    </nav>

    <div class="main">
      <header class="topbar">
        <div class="crumbs"><span>${esc(projectName)}</span><span class="dim">/</span><span class="here">${
    state.view.name === "inbox"
      ? "Inbox"
      : state.view.name === "specs"
      ? "Specs"
      : state.view.name === "task"
      ? ref(state.view.iid)
      : state.view.name === "admin"
      ? "Admin"
      : state.view.name === "settings"
      ? "Settings"
      : state.view.name === "pending"
      ? "Waiting for approval"
      : esc(state.view.slug || "Spec")
  }</span></div>
        <div class="topbar-actions">
          <button class="btn btn--quiet btn--sm" type="button" data-action="refresh">${icon("activity")} Refresh</button>
        </div>
      </header>

      <main class="page${state.view.name === "task" ? " page--composer" : ""}">
        ${
    state.error
      ? `<div class="banner">${icon("alert")} ${esc(state.error)} <button class="btn btn--sm" type="button" data-action="refresh">Retry</button></div>`
      : ""
  }
        ${
    state.view.name === "inbox"
      ? inboxView(needs, flight)
      : state.view.name === "specs"
      ? renderSpecs()
      : state.view.name === "task"
      ? renderTask()
      : state.view.name === "pending"
      ? hostedPage(renderPending(state.hosted || {}))
      : state.view.name === "settings"
      ? hostedPage(renderSettings(state.hosted || {}))
      : state.view.name === "admin"
      ? hostedPage(renderAdmin(state.hostedAdmin || {}))
      : renderSpec()
  }
      </main>
    </div>

    <nav class="tabbar" aria-label="Main">
      <a href="#/inbox" ${state.view.name === "inbox" ? 'aria-current="page"' : ""}>${icon("inbox")}<span>Inbox ${needs}</span></a>
      <a href="#/specs" ${state.view.name === "specs" || state.view.name === "spec" ? 'aria-current="page"' : ""}>${icon("specs")}<span>Specs</span></a>
      <span>${icon("activity")}<span>Activity</span></span>
      <span>${icon("sessions")}<span>Sessions</span></span>
    </nav>
  </div>`;
}

function hostedPage(html) {
  return `${state.notice ? `<div class="banner">${esc(state.notice)}</div>` : ""}${html}`;
}

function inboxView(needs, flight) {
  return `
        <p class="eyebrow">${
    flight
      ? '<span class="pulse"></span>' + flight + " running"
      : "Nothing is running"
  }${state.updatedAt ? ` · updated ${clock(state.updatedAt)}` : ""}</p>
        <h1 class="title">${
    needs === 0
      ? "Nothing needs you."
      : `${needs} thing${needs === 1 ? "" : "s"} need${needs === 1 ? "s" : ""} you.`
  }${flight ? ` <span class="dim">${flight} agent${flight === 1 ? "" : "s"} getting on with it.</span>` : ""}</h1>

        ${summary()}

        <div class="shell-2" style="margin-top:26px">
          <div>
            ${band("needs", "Needs you") || (state.loading ? "" : `<div class="empty"><b>Nothing needs you.</b>No blocked MRs, no agent questions, no docs waiting.</div>`)}
            ${band("flight", "In flight")}
            ${band("quiet", "Quiet")}
            ${
    state.loading && !state.inbox
      ? `<div class="stack">${'<div class="skeleton"></div>'.repeat(3)}</div>`
      : ""
  }
          </div>
          ${aside()}
        </div>`;
}

function render() {
  if (!state.user) {
    root.innerHTML = renderLogin();
    return;
  }
  root.innerHTML = renderApp();
}

/* ── data ──────────────────────────────────────────────────────────────── */

async function load() {
  state.loading = true;
  state.error = null;
  try {
    const session = await pull("/api/session");
    state.user = session.user;
    if (session.forge) state.forge = session.forge;
    state.view = parseRoute();

    // Not served on a relay that is not hosted: then nothing new shows.
    state.hosted = await pull("/api/hosted/me").catch(() => null);
    if (
      state.hosted && state.hosted.accounts.some((a) => a.state === "pending") &&
      !state.hosted.accounts.some((a) => a.state === "approved") &&
      !state.hosted.admin && state.view.name === "inbox"
    ) {
      location.hash = "#/pending";
      state.view = { name: "pending" };
    }
    if (state.view.name === "admin") {
      state.hostedAdmin = await pull("/api/hosted/admin");
    }

    // The rail and the inbox badge are part of every view, so the inbox is
    // always read; the spec payload is the only view-specific request.
    const inbox = await pull("/api/inbox");
    state.inbox = inbox.inbox;
    state.projects = inbox.projects;
    state.updatedAt = new Date().toISOString();
    // Drop a selection the account can no longer see, rather than an empty page.
    if (
      state.selection.kind === "project" &&
      !state.projects.some((p) => p.id === state.selection.id)
    ) state.selection = { kind: "all" };
    if (state.selection.kind === "group" && !groups().some(([g]) =>
      g === state.selection.path
    )) state.selection = { kind: "all" };

    if (state.view.name === "task") {
      const query = new URLSearchParams({
        projectId: String(state.view.projectId),
        iid: String(state.view.iid),
      });
      const body = await pull(`/api/task?${query}`);
      state.task = body.task;
    }

    if (state.view.name === "specs" || state.view.name === "spec") {
      if (state.view.name === "spec" && state.view.slug) {
        const projectId = state.view.projectId;
        if (!projectId) throw new Error("no project to read the spec from");
        const query = new URLSearchParams({
          projectId: String(projectId),
          slug: state.view.slug,
        });
        const body = await pull(`/api/specs?${query}`);
        state.spec = body.spec;
      } else {
        const ids = selectedProjectIds();
        let url;
        if (state.selection.kind === "project") {
          url = `/api/specs?projectId=${encodeURIComponent(
            String(state.selection.id),
          )}`;
        } else if (state.selection.kind === "group") {
          // A group is a real filter: ask for exactly its projects.
          url = `/api/specs?projectIds=${ids.slice(0, 12).join(",")}`;
        } else {
          // "All projects" is a hundred projects on this instance. Let the
          // server find the busiest one that actually has a spec tree.
          url = "/api/specs?auto=1";
        }
        const body = await pull(url);
        state.specs = body.specs || [];
        state.probed = body.probed;
        if (body.projectId && state.selection.kind === "all") {
          state.lastAuto = body.projectId;
        }
      }
    }
  } catch (error) {
    if (error.status === 401) {
      state.user = null;
      state.inbox = null;
      state.loading = false;
      render();
      return;
    }
    state.error = String(error.message || error);
  } finally {
    state.loading = false;
    render();
  }
}

async function refresh() {
  if (refreshing) return refreshing;
  refreshing = load().finally(() => {
    refreshing = null;
  });
  return refreshing;
}

/* ── events ────────────────────────────────────────────────────────────── */

root.addEventListener("submit", (event) => {
  const form = event.target.closest("[data-task-reply]");
  if (!form) return;
  event.preventDefault();
  void sendReply(form);
});

async function sendReply(form) {
  const textarea = form.querySelector("textarea");
  const body = (textarea?.value || "").trim();
  if (!body) return;
  const button = form.querySelector("button[type=submit]");
  if (button) {
    button.disabled = true;
    button.textContent = "Sending…";
  }
  try {
    const res = await fetch("/api/task/comment", {
      method: "POST",
      credentials: "same-origin",
      headers: {
        "content-type": "application/json",
        origin: location.origin,
      },
      body: JSON.stringify({
        projectId: Number(form.getAttribute("data-project")),
        iid: Number(form.getAttribute("data-iid")),
        body,
      }),
    });
    if (!res.ok) {
      const detail = await res.json().catch(() => ({}));
      throw new Error(detail.error || `post failed: ${res.status}`);
    }
    if (textarea) textarea.value = "";
    await load();
  } catch (error) {
    state.error = `Could not post the reply: ${String(error.message || error)}`;
    render();
  } finally {
    if (button) {
      button.disabled = false;
      button.textContent = "Reply";
    }
  }
}

async function runTaskAction(button) {
  const action = button.getAttribute("data-task-action");
  const projectId = Number(button.getAttribute("data-project"));
  const iid = Number(button.getAttribute("data-iid"));
  let note = "";
  if (action === "request-changes") {
    const textarea = root.querySelector("#reply");
    note = (textarea?.value || "").trim();
    if (!note) {
      state.notice = "Write what to change in the reply box first.";
      render();
      textarea?.focus();
      return;
    }
  }
  if (action === "merge" && !confirm(`Merge !${iid} once its pipeline passes?`)) return;
  if (action === "stop" && !confirm(`Stop the running session on !${iid}?`)) return;
  button.disabled = true;
  try {
    const res = await fetch("/api/task/action", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json", origin: location.origin },
      body: JSON.stringify({ projectId, iid, action, ...(note ? { note } : {}) }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `failed: ${res.status}`);
    state.notice = body.message || "Done.";
    if (action === "request-changes") {
      const textarea = root.querySelector("#reply");
      if (textarea) textarea.value = "";
    }
    await load();
  } catch (error) {
    state.notice = `${ACTION_LABELS[action] || action}: ${String(error.message || error)}`;
    render();
  } finally {
    button.disabled = false;
  }
}

async function toggleDiff(button) {
  const projectId = Number(button.getAttribute("data-project"));
  const iid = Number(button.getAttribute("data-iid"));
  const key = `${projectId}!${iid}`;
  if (state.diff && state.diff.key === key) {
    state.diff = null;
    render();
    return;
  }
  state.diff = { key, files: null };
  render();
  try {
    const res = await fetch(`/api/task/diff?projectId=${projectId}&iid=${iid}`, {
      credentials: "same-origin",
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `failed: ${res.status}`);
    if (state.diff?.key === key) state.diff = { key, files: body.files || [] };
  } catch (error) {
    if (state.diff?.key === key) {
      state.diff = { key, files: [], error: `Could not load the diff: ${String(error.message || error)}` };
    }
  }
  render();
}

async function hostedPost(path, body) {
  const res = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error || `failed: ${res.status}`);
  return out;
}

async function hostedAction(action, login, data) {
  const runtime = data.get("runtime") || null;
  switch (action) {
    case "request-slopkit":
      return hostedPost("/api/hosted/onboarding", { login, runtime: { kind: "slopkit", name: data.get("name") } });
    case "request-own":
      return hostedPost("/api/hosted/onboarding", { login, runtime: { kind: "own", url: data.get("url"), token: data.get("token") } });
    case "set-own":
      return hostedPost("/api/hosted/runtime", { login, url: data.get("url"), token: data.get("token") });
    case "remove-runtime":
      return hostedPost("/api/hosted/runtime/remove", { login });
    case "approve":
      return hostedPost("/api/hosted/admin/approve", { login, runtime });
    case "invite":
      return hostedPost("/api/hosted/admin/invite", { login: data.get("login"), runtime });
    case "uninvite":
      return hostedPost("/api/hosted/admin/uninvite", { login });
    case "set-slopkit":
      return hostedPost("/api/hosted/admin/runtime", { login, runtime });
    case "remove-tenant":
      if (!confirm(`Remove tenant gh-${login} and its runtime?`)) return null;
      return hostedPost("/api/hosted/admin/remove", { login });
  }
  return null;
}

async function runHosted(action, login, data) {
  try {
    await hostedAction(action, login, data);
    state.notice = "Saved.";
  } catch (error) {
    state.notice = String(error.message || error);
  }
  await load();
}

root.addEventListener("submit", (event) => {
  const form = event.target.closest?.(".hosted-form");
  if (!form) return;
  event.preventDefault();
  void runHosted(form.dataset.action, form.dataset.login, new FormData(form));
});

root.addEventListener("click", (event) => {
  const hostedButton = event.target.closest(".hosted-btn");
  if (hostedButton) {
    event.preventDefault();
    void runHosted(hostedButton.dataset.action, hostedButton.dataset.login, new FormData());
    return;
  }
  const actionButton = event.target.closest("[data-task-action]");
  if (actionButton) {
    void runTaskAction(actionButton);
    return;
  }
  const diffButton = event.target.closest("[data-task-diff]");
  if (diffButton) {
    void toggleDiff(diffButton);
    return;
  }
  const toggle = event.target.closest("[data-toggle-group]");
  if (toggle) {
    const group = toggle.getAttribute("data-toggle-group");
    if (state.collapsed.has(group)) state.collapsed.delete(group);
    else state.collapsed.add(group);
    render();
    return;
  }

  const scope = event.target.closest("[data-scope]");
  if (scope) {
    const kind = scope.getAttribute("data-scope");
    if (kind === "all") state.selection = { kind: "all" };
    else if (kind === "group") {
      state.selection = {
        kind: "group",
        path: scope.getAttribute("data-path") || "",
      };
    } else {
      state.selection = {
        kind: "project",
        id: Number(scope.getAttribute("data-id")),
      };
    }
    state.spec = null;
    // Specs are view-scoped, the inbox is filtered in place.
    if (state.view.name !== "inbox") {
      state.view = { name: "specs" };
      void load();
    } else {
      render();
    }
    return;
  }

  const epicHead = event.target.closest(".epic-head");
  if (epicHead) {
    const epic = epicHead.closest(".epic");
    epic.dataset.open = epic.dataset.open === "true" ? "false" : "true";
    return;
  }
  const action = event.target.closest("[data-action]")?.getAttribute(
    "data-action",
  );
  if (action === "refresh") void refresh();
  if (action === "logout") void logout();
});

async function logout() {
  await fetch("/auth/logout", {
    method: "POST",
    credentials: "same-origin",
    headers: { origin: location.origin },
  });
  state.user = null;
  state.inbox = null;
  render();
}

window.addEventListener("hashchange", () => {
  state.view = parseRoute();
  state.spec = null;
  state.error = null;
  state.notice = null;
  state.diff = null;
  render();
  void load();
});

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && state.user) void refresh();
});

setInterval(() => {
  if (document.visibilityState === "visible" && state.user) void refresh();
}, 30_000);

void load();
