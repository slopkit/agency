/**
 * SlopKit relay console — app shell and inbox.
 *
 * No build step: this file is served as a module and imports nothing. The
 * console is small enough that a bundler would be more toolchain than product;
 * every screen is a render function over data the relay already computed.
 */

const state = {
  /** @type {{ id: number, username: string } | null} */
  user: null,
  /** @type {{ needs: any[], flight: any[], quiet: any[], counts: any } | null} */
  inbox: null,
  /** @type {Array<{ id: number, path: string, name: string }>} */
  projects: [],
  /** @type {number | null} */
  project: null,
  /** @type {Array<any>} */
  specs: [],
  /** @type {number | undefined} */
  probed: undefined,
  /** @type {any} */
  spec: null,
  /** @type {{ name: "inbox" | "specs" | "spec", projectId?: number, slug?: string }} */
  view: { name: "inbox" },
  loading: true,
  /** @type {string | null} */
  error: null,
  /** @type {string | null} */
  updatedAt: null,
};

function parseRoute() {
  const hash = location.hash.replace(/^#\/?/, "");
  const parts = hash.split("/").filter(Boolean);
  if (parts[0] === "specs" && parts[1] && parts[2]) {
    return { name: "spec", projectId: Number(parts[1]), slug: parts[2] };
  }
  if (parts[0] === "specs") return { name: "specs" };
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

async function pull(url) {
  const res = await fetch(url, {
    headers: { accept: "application/json" },
    credentials: "same-origin",
  });
  if (res.status === 401) {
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
};

function icon(name, cls = "icon") {
  return `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${
    ICONS[name] || ""
  }</svg>`;
}

function roundsPips(rounds) {
  if (rounds == null) return "";
  const filled = Math.max(0, Math.min(5, rounds));
  const pips = Array.from(
    { length: 5 },
    (_, i) => `<i class="${i < filled ? "on" : ""}"></i>`,
  ).join("");
  const attrs = filled >= 5 ? ' data-full="true"' : filled >= 4 ? ' data-hot="true"' : "";
  return `<span class="rounds"${attrs} aria-label="${filled} of 5 rounds">${pips}<span class="rounds-label">${filled}/5</span></span>`;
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

function visible(item) {
  return state.project == null || item.projectId === state.project;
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

function taskRow(task, index) {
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
    task.mrIid ? `<span class="mono">!${esc(task.mrIid)}</span>` : "",
    task.session
      ? `<span class="agent">${
        task.session.status === "running" ? '<span class="pulse"></span>' : ""
      }${esc(task.session.role)} · ${esc(task.session.status)}</span>`
      : "",
    !task.mrIid ? '<span class="dim">no MR recorded</span>' : "",
  ].filter(Boolean).join("");
  return `<a class="task-row" href="${task.url ? esc(task.url) : "#"}"${
    task.url ? ' target="_blank" rel="noopener"' : ""
  } data-state="${state}">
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

function epicGroup(epic, index) {
  const tasks = epic.tasks.map((task, i) =>
    taskRow(task, `${index}.${i + 1}`)
  ).join("");
  return `<div class="epic" data-open="true">
    <button class="epic-head" type="button">
      <span class="caret">${icon("chevron")}</span>
      <span class="epic-title">
        <b>${esc(epic.title)}</b>
        <span><span class="mono">${esc(epic.slug)}</span>${epic.mrIid ? ` · <span class="mono">!${esc(epic.mrIid)}</span>` : ""} · ${epic.merged} of ${epic.total} merged</span>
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
      <p>Sign in with GitLab. You see exactly the projects your account can see, and your
      comments and approvals post as you.</p>
      <a class="btn btn--primary" href="/auth/login">Sign in with GitLab</a>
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
  return `<a class="card" href="${esc(item.webUrl)}" target="_blank" rel="noopener"${
    tone ? ` data-tone="${tone}"` : ""
  }>
    <span class="card-mark">${markFor(item)}</span>
    <div class="card-body">
      <div class="card-kicker">
        <span>${esc(item.projectPath)}</span><span class="dim">·</span>
        <span>!${esc(item.iid)}</span><span class="dim">·</span>
        <span>${esc(item.kind)}</span>
      </div>
      <span class="card-title">${esc(item.title)}</span>
      <p class="card-why">${esc(item.reason)}</p>
      <div class="card-foot">
        ${statusChip(item)}
        ${roundsPips(item.rounds)}
        ${session}
        ${item.nextAction ? `<span class="dim">next: ${esc(item.nextAction)}</span>` : ""}
      </div>
    </div>
    <div class="card-actions"><span class="btn btn--sm btn--quiet">Open in GitLab ↗</span></div>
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
        `<div class="aside-row"><span class="pulse"></span><span class="grow">!${esc(i.iid)} · ${esc(i.session.role)}</span><span class="mono">${esc(i.projectPath.split("/").pop())}</span></div>`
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
  const project = state.projects.find((p) => p.id === state.project) ??
    state.projects[0];
  if (!project) {
    return `<div class="empty"><b>No projects.</b>Your GitLab account cannot see an enrolled project.</div>`;
  }
  if (!state.specs.length) {
    if (state.loading) {
      return `<div class="stack">${'<div class="skeleton"></div>'.repeat(3)}</div>`;
    }
    const looked = state.probed ? `the ${state.probed} busiest projects` : esc(project.path);
    return `<div class="empty"><b>No specs found in ${looked}.</b>
      Pick a project in the rail to look somewhere else. A spec appears here once its
      <span class="mono">kit::spec</span> MR is merged.</div>`;
  }
  return `<div class="section-head" style="margin-top:0">
      <h2>${esc(project.path)}</h2>
      <span class="mono dim" style="margin-left:auto">${state.specs.length} specs</span>
    </div>
    <div class="spec-grid">${state.specs.map((spec) => `
      <a class="spec-card" href="#/specs/${project.id}/${spec.slug}">
        <span>
          <b>${esc(spec.title)}</b>
          <span class="mono">${esc(spec.slug)}</span>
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
  const epics = spec.epics.map((epic, i) => epicGroup(epic, i + 1)).join("");
  const orphans = spec.orphans.length
    ? `<div class="section-head"><h2>Loose tasks</h2><span class="mono dim">${spec.orphans.length}</span></div>
       <div class="tree">${spec.orphans.map((task, i) => taskRow(task, `·${i + 1}`)).join("")}</div>`
    : "";
  return `<p class="eyebrow"><span class="chip chip--kind">spec</span><span class="mono">${esc(spec.path)}</span></p>
    <h1 class="title">${esc(spec.title)}</h1>
    <div class="meta">
      ${
    spec.url
      ? `<span>Spec MR <a href="${esc(spec.url)}" target="_blank" rel="noopener" class="mono">!${esc(spec.sourceMrIid)}</a></span><span class="dim">·</span>`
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

function renderApp() {
  const needs = items("needs").length;
  const flight = items("flight").length;
  const viewProject = state.view.projectId ?? state.project;
  const projectName = viewProject == null
    ? "All projects"
    : state.projects.find((p) => p.id === viewProject)?.path || "Project";

  const projects = state.projects.map((p) => {
    const live = (state.inbox?.flight || []).some((i) => i.projectId === p.id);
    return `<button class="proj" type="button" data-project="${p.id}" aria-pressed="${
      state.project === p.id
    }"${live ? ' data-live="true"' : ""}><i></i>${esc(p.path)}</button>`;
  }).join("");

  return `<div class="app">
    <nav class="rail" aria-label="Main">
      <div class="rail-brand"><b>SlopKit</b><span>relay</span></div>
      <a class="rail-item" href="#/inbox" ${state.view.name === "inbox" ? 'aria-current="page"' : ""}>${icon("inbox")} Inbox <span class="count chip chip--attention mono">${needs}</span></a>
      <a class="rail-item" href="#/specs" ${state.view.name !== "inbox" ? 'aria-current="page"' : ""}>${icon("specs")} Specs</a>
      <span class="rail-item" aria-disabled="true">${icon("activity")} Activity <span class="soon">next</span></span>
      <span class="rail-item" aria-disabled="true">${icon("sessions")} Sessions <span class="soon">next</span></span>
      <div class="rail-label">Projects</div>
      <div class="rail-projects">
        <button class="proj" type="button" data-project="all" aria-pressed="${
    state.project == null
  }"><i></i>All projects</button>
        ${projects}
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
      : esc(state.view.slug || "Spec")
  }</span></div>
        <div class="topbar-actions">
          <button class="btn btn--quiet btn--sm" type="button" data-action="refresh">${icon("activity")} Refresh</button>
        </div>
      </header>

      <main class="page">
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
      : renderSpec()
  }
      </main>
    </div>

    <nav class="tabbar" aria-label="Main">
      <a href="#/inbox" ${state.view.name === "inbox" ? 'aria-current="page"' : ""}>${icon("inbox")}<span>Inbox ${needs}</span></a>
      <a href="#/specs" ${state.view.name !== "inbox" ? 'aria-current="page"' : ""}>${icon("specs")}<span>Specs</span></a>
      <span>${icon("activity")}<span>Activity</span></span>
      <span>${icon("sessions")}<span>Sessions</span></span>
    </nav>
  </div>`;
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
    state.view = parseRoute();

    // The rail and the inbox badge are part of every view, so the inbox is
    // always read; the spec payload is the only view-specific request.
    const inbox = await pull("/api/inbox");
    state.inbox = inbox.inbox;
    state.projects = inbox.projects;
    state.updatedAt = new Date().toISOString();
    if (
      state.project != null &&
      !state.projects.some((p) => p.id === state.project)
    ) state.project = null;

    if (state.view.name === "specs" || state.view.name === "spec") {
      const chosen = state.view.projectId || state.project;
      if (state.view.name === "spec" && state.view.slug) {
        if (!chosen) throw new Error("no project to read the spec from");
        const query = new URLSearchParams({
          projectId: String(chosen),
          slug: state.view.slug,
        });
        const body = await pull(`/api/specs?${query}`);
        state.spec = body.spec;
        state.view = { ...state.view, projectId: chosen };
      } else if (chosen) {
        const body = await pull(
          `/api/specs?projectId=${encodeURIComponent(String(chosen))}`,
        );
        state.specs = body.specs;
        state.view = { name: "specs", projectId: chosen };
      } else {
        // No project picked: the server walks the list until it finds one with
        // specs, because "most recently active" is rarely the one with a tree.
        const body = await pull("/api/specs?auto=1");
        state.specs = body.specs;
        state.probed = body.probed;
        if (body.projectId) {
          state.project = body.projectId;
          state.view = { name: "specs", projectId: body.projectId };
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

root.addEventListener("click", (event) => {
  const projectButton = event.target.closest("[data-project]");
  if (projectButton) {
    const value = projectButton.getAttribute("data-project");
    state.project = value === "all" ? null : Number(value);
    if (state.view.name !== "inbox" && state.project != null) {
      state.view = { name: "specs", projectId: state.project };
      state.spec = null;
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
