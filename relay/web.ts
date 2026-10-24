/** HTML dashboard for kit-relay (ephemeral sessions / events / logs). */

export type DashboardView = {
  commit: string;
  runtimeUrl: string;
  sessions: Array<{
    name: string;
    id?: string;
    projectId?: string;
    mrIid?: number;
    role?: string;
    lastAt: string;
  }>;
  events: Array<{
    at: string;
    kind: string;
    projectId?: string;
    mrIid?: number;
    role?: string;
    action?: string;
    sessionName?: string;
    sessionId?: string;
    detail?: string;
    ok?: boolean;
  }>;
  logs: Array<{ at: string; level: string; text: string }>;
  /**
   * The operator start panel's first paint. Absent values mean "not read
   * yet" (or unavailable): the panel then fills itself from the JSON routes
   * on load, which is also the path a JS-less client gets a plain form for.
   */
  /** False when no start-panel cookie is present: the page shows login. */
  signedIn?: boolean;
  operator?: {
    projects: Array<{ id: string; path: string; name: string }>;
    env: Array<{ name: string; present: boolean }>;
    error?: string;
  };
};

const RIG_LIME = "#84cc16";
const RIG_LIME_DEEP = "#4d7c0f";

const CSS = `
:root {
  --font-display: "Bricolage Grotesque", ui-sans-serif, system-ui, sans-serif;
  --rig-primary: ${RIG_LIME};
  --rig-secondary: ${RIG_LIME_DEEP};
  --page-bg: #0a0c10;
  --text: #e8e8ec;
  --text-muted: #8b92a0;
  --surface: #12151c;
  --surface-border: #252a36;
  --surface-divider: #1e232d;
  color-scheme: dark;
}
*, *::before, *::after { box-sizing: border-box; }
html, body { margin: 0; min-height: 100vh; }
body {
  font-family: ui-sans-serif, system-ui, sans-serif;
  font-size: 1rem; line-height: 1.5; color: var(--text);
  background:
    radial-gradient(ellipse 80% 45% at 50% -5%, color-mix(in srgb, var(--rig-primary) 18%, transparent), transparent),
    var(--page-bg);
}
a { color: var(--rig-primary); text-decoration: none; }
a:hover { text-decoration: underline; }
.page-shell { width: 100%; max-width: 80rem; margin: 0 auto; padding: clamp(1.5rem, 4vw, 3rem) 1.5rem 4rem; }
.site-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 1rem; padding: 0 0 1.5rem; }
.brand { display: flex; align-items: center; gap: 1rem; }
.logo-text {
  margin: 0; font-family: var(--font-display); font-size: clamp(2rem, 6vw, 3.5rem);
  font-weight: 800; letter-spacing: -0.045em; line-height: 0.95;
  background: linear-gradient(135deg, var(--rig-primary), var(--rig-secondary));
  -webkit-background-clip: text; background-clip: text; color: transparent;
}
.logo-tagline { margin: 0.25rem 0 0; color: var(--text-muted); }
.hero-title { margin: 0 0 0.5rem; font-family: var(--font-display); font-size: 1.75rem; font-weight: 700; }
.hero-lede { margin: 0 0 1.5rem; color: var(--text-muted); max-width: 40rem; }
.grid { display: grid; gap: 1.25rem; }
@media (min-width: 960px) { .grid { grid-template-columns: 1fr 1fr; } .logs-full { grid-column: 1 / -1; } }
.panel {
  border: 1px solid var(--surface-border); border-radius: 1rem; background: var(--surface);
  padding: 1rem 1.1rem; min-height: 12rem;
}
.panel h3 { margin: 0 0 0.75rem; font-family: var(--font-display); font-size: 1.15rem; color: var(--rig-primary); }
.list { margin: 0; padding: 0; list-style: none; display: flex; flex-direction: column; gap: 0.55rem; }
.row {
  display: flex; flex-wrap: wrap; gap: 0.35rem 0.75rem; align-items: baseline;
  font-size: 0.85rem; color: var(--text-muted);
}
.row strong { color: var(--text); font-weight: 600; }
.mono { font-family: "Geist Mono", ui-monospace, monospace; font-size: 0.8rem; }
.log-pane {
  margin: 0; padding: 0.75rem 0.85rem; max-height: 28rem; overflow: auto;
  border-radius: 0.75rem; border: 1px solid var(--surface-border); background: #0e1016;
  font-family: "Geist Mono", ui-monospace, monospace; font-size: 0.75rem; line-height: 1.45;
  white-space: pre-wrap; word-break: break-word;
}
.log-err { color: #fca5a5; }
.empty { color: var(--text-muted); margin: 0; }
.chip {
  display: inline-flex; padding: 2px 8px; border-radius: 999px; font-size: 12px; font-weight: 600;
  border: 1px solid color-mix(in srgb, var(--rig-primary) 30%, var(--surface-border));
  color: var(--rig-primary);
}
.token-form { display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: end; margin: 0 0 1rem; }
.token-form label { display: flex; flex-direction: column; gap: 0.25rem; font-size: 0.8rem; color: var(--text-muted); flex: 1; min-width: 12rem; }
.token-form input {
  font: inherit; padding: 0.45rem 0.65rem; border-radius: 0.55rem;
  border: 1px solid var(--surface-border); background: #0e1016; color: var(--text);
}
.btn {
  appearance: none; font: inherit; font-size: 0.85rem; font-weight: 600; padding: 0.45rem 0.9rem;
  border-radius: 999px; cursor: pointer; border: 1px solid color-mix(in srgb, var(--rig-primary) 35%, var(--surface-border));
  background: color-mix(in srgb, var(--rig-primary) 12%, transparent); color: var(--rig-primary);
}
.site-footer { margin-top: 2rem; padding-top: 1rem; border-top: 1px solid var(--surface-divider); color: var(--text-muted); font-size: 0.85rem; }
.panel textarea, .panel select {
  font: inherit; font-size: 0.85rem; padding: 0.45rem 0.65rem; border-radius: 0.55rem;
  border: 1px solid var(--surface-border); background: #0e1016; color: var(--text);
  width: 100%;
}
.start-form { display: flex; flex-direction: column; gap: 0.6rem; }
.start-form label { display: flex; flex-direction: column; gap: 0.25rem; font-size: 0.8rem; color: var(--text-muted); }
.start-row { display: flex; flex-wrap: wrap; gap: 0.6rem; align-items: end; }
.start-row > label { flex: 1; min-width: 12rem; }
.warn { color: #fca5a5; margin: 0; font-size: 0.85rem; }
.ok-bad { color: #fca5a5; }
.ok-good { color: #a3e635; }
`;

function esc(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    // Quotes and brackets do not make a `javascript:` href safe, so a value
    // used as a URL also loses its scheme unless it is http(s) or a path.
    .replaceAll("'", "&#39;");
}

/** A session link, or "" when the value is not an http(s) URL. */
function safeHref(value: string): string {
  const trimmed = (value || "").trim();
  return /^https?:\/\//i.test(trimmed) ? esc(trimmed) : "";
}

/** One readiness chip: present names are fine, missing ones are a warning. */
function envChips(rows: Array<{ name: string; present: boolean }>): string {
  if (!rows.length) return `<p class="empty">Readiness unknown.</p>`;
  return `<p class="row">${
    rows.map((r) =>
      `<span class="chip${
        r.present ? "" : " warn-chip"
      }" title="${r.present ? "present" : "missing"}">${esc(r.name)}${
        r.present ? "" : " (missing)"
      }</span>`
    ).join(" ")
  }</p>`;
}

/** Server-rendered project options for the first paint. */
function projectOptions(
  projects: Array<{ id: string; path: string; name: string }>,
): string {
  if (!projects.length) {
    return `<option value="">no projects loaded</option>`;
  }
  return projects
    .map((p) => `<option value="${esc(p.id)}">${esc(p.path)}</option>`)
    .join("");
}

/**
 * The operator start panel. The form posts to `/api/operator/start`; the page
 * script intercepts it when it can, so without JS the browser still POSTs and
 * gets `renderStartResult` back instead of the dashboard.
 */
function operatorPanel(view: DashboardView): string {
  if (view.signedIn === false) {
    return `<section class="panel logs-full" id="operator-start">
        <h3>Start an operator session</h3>
        <p class="empty">Sign in to start a session. The panel needs the runtime token once; it is stored as an HttpOnly cookie.</p>
        <p><a class="btn" href="/login">Sign in</a></p>
      </section>`;
  }
  const projects = view.operator?.projects ?? [];
  const env = view.operator?.env ?? [];
  const error = view.operator?.error
    ? `<p class="warn">${esc(view.operator.error)}</p>`
    : "";
  return `<section class="panel logs-full" id="operator-start">
        <h3>Start an operator session</h3>
        <p class="empty" style="margin-bottom:0.6rem">Pick a project, and optionally one of its open MRs. A start names the session <span class="mono">agency-operator-&lt;conversation id&gt;</span>.</p>
        ${error}
        <form class="start-form" method="post" action="/api/operator/start" id="start-form">
          <div class="start-row">
            <label>Project
              <select name="projectId" id="start-project" required>${projectOptions(projects)}</select>
            </label>
            <label>MR (optional — project-only starts cannot reply on an MR)
              <select name="mrIid" id="start-mr"><option value="">project only</option></select>
            </label>
          </div>
          <div class="start-row">
            <label>Conversation id
              <input name="conversationId" id="start-conversation" autocomplete="off" placeholder="derived from the MR or the start time" readonly />
            </label>
            <button type="button" class="btn" id="start-customize">Customize id</button>
          </div>
          <label>Opening message (optional)
            <textarea name="prompt" id="start-prompt" rows="3" maxlength="8000"></textarea>
          </label>
          <div class="start-row">
            <button type="submit" class="btn" id="start-submit">Start</button>
            <span class="empty">A project-only start cannot reply on an MR: <span class="mono">mr_comment</span> needs a merge-request iid.</span>
          </div>
        </form>
        <p id="start-result" class="empty" role="status"></p>
        <h3 style="margin-top:1rem">Operator readiness</h3>
        ${envChips(env)}
      </section>`;
}

/**
 * What a JS-less start gets back. Same escaping rules as the dashboard: every
 * interpolated value went through `esc`, and no secret is ever in here — the
 * payload is the session's name, id and URL.
 */
/**
 * The login form. Its own page because it is the one route reachable before the
 * cookie exists: a small form posting `token` to `/api/session`, which stores it
 * as an HttpOnly cookie and redirects back to the dashboard.
 */
export function renderLogin(opts: {
  error?: string;
  runtimeUrl?: string;
}): string {
  const error = opts.error ? `<p class="warn">${esc(opts.error)}</p>` : "";
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>kit-relay — sign in</title>
  <style>${CSS}</style>
</head>
<body>
  <div class="page-shell">
    <h2 class="hero-title">Sign in to the kit-relay panel</h2>
    <p class="hero-lede">The panel starts operator sessions, so it asks for the runtime token once. It is stored as an HttpOnly cookie and never rendered back into the page.</p>
    ${error}
    <form class="start-form" method="post" action="/api/session" style="max-width:32rem">
      <label>Rig runtime token
        <input name="token" type="password" autocomplete="off" required />
      </label>
      <button type="submit" class="btn">Sign in</button>
    </form>
  </div>
</body>
</html>`;
}

export function renderStartResult(data: {
  action: string;
  name: string;
  id: string;
  sessionUrl: string;
}): string {
  const href = safeHref(data.sessionUrl);
  const link = href ? `<p><a href="${href}">${esc(data.sessionUrl)}</a></p>` : "";
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>kit-relay — session started</title>
  <style>${CSS}</style>
</head>
<body>
  <div class="page-shell">
    <h2 class="hero-title">Session ${esc(data.action)}</h2>
    <p class="row"><strong>${esc(data.name)}</strong> <span class="mono">${esc(data.id)}</span></p>
    ${link}
    <p><a href="/">Back to the dashboard</a></p>
  </div>
</body>
</html>`;
}

export function renderRelayDashboard(view: DashboardView): string {
  const runtime = view.runtimeUrl.replace(/\/$/, "");
  const sessions = view.sessions.length
    ? `<ul class="list" id="sessions">${
      view.sessions.map((s) => {
        const href = `${runtime}/sessions/${encodeURIComponent(s.name)}`;
        return `<li class="row">
          <a class="mono" href="${esc(href)}" target="_blank" rel="noopener">${esc(s.name)}</a>
          ${s.role ? `<span class="chip">${esc(s.role)}</span>` : ""}
          <span>${esc(s.lastAt)}</span>
        </li>`;
      }).join("")
    }</ul>`
    : `<p class="empty" id="sessions">No sessions yet (ephemeral — clears on restart).</p>`;

  const events = view.events.length
    ? `<ul class="list" id="events">${
      view.events.map((e) => {
        const okClass = e.ok === false
          ? "ok-bad"
          : e.ok === true
          ? "ok-good"
          : "";
        return `<li class="row">
          <span class="mono">${esc(e.at.slice(11, 19))}</span>
          <strong class="${okClass}">${esc(e.action || e.kind)}</strong>
          ${e.sessionName ? `<span class="mono">${esc(e.sessionName)}</span>` : ""}
          ${e.detail ? `<span>${esc(e.detail)}</span>` : ""}
          ${e.projectId && e.mrIid != null ? `<span>!${e.mrIid} @${esc(e.projectId)}</span>` : ""}
        </li>`;
      }).join("")
    }</ul>`
    : `<p class="empty" id="events">No events yet.</p>`;

  const logs = view.logs.length
    ? `<pre class="log-pane" id="logs">${
      view.logs.map((l) => {
        const cls = l.level === "error" ? "log-err" : "";
        return `<span class="${cls}">${esc(l.text)}\n</span>`;
      }).join("")
    }</pre>`
    : `<p class="empty" id="logs">No relay logs yet.</p>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>SlopKit kit-relay</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Bricolage+Grotesque:opsz,wght@12..96,400..800&family=Geist+Mono:wght@400..600&display=swap" rel="stylesheet" />
  <style>${CSS}</style>
</head>
<body>
  <div class="page-shell">
    <header class="site-header">
      <div class="brand">
        <div>
          <h1 class="logo-text">SlopKit</h1>
          <p class="logo-tagline">kit-relay</p>
        </div>
      </div>
    </header>
    <h2 class="hero-title">Webhook acceptor</h2>
    <p class="hero-lede">Recent Rig sessions, dispatch events, and relay logs. State is in-memory and clears when this pod restarts.</p>
    <p class="hero-lede" style="margin-top:0;font-size:0.85rem">Rig sessions, dispatch events and relay logs. State is in-memory and clears when this pod restarts.</p>
    <div class="grid">
      ${operatorPanel(view)}
      <section class="panel">
        <h3>Sessions</h3>
        ${sessions}
      </section>
      <section class="panel">
        <h3>Recent events</h3>
        ${events}
      </section>
      <section class="panel logs-full">
        <h3>Relay logs</h3>
        ${logs}
      </section>
    </div>
    <footer class="site-footer">kit-relay ${esc(view.commit || "dev")} · runtime ${esc(runtime)}</footer>
  </div>
  <script>
    async function refresh() {
      try {
        const res = await fetch("/api/state");
        if (!res.ok) return;
        const data = await res.json();
        const runtime = (data.runtimeUrl || "").replace(/\\/$/, "");
        const sess = document.getElementById("sessions");
        if (sess) {
          if (!data.sessions?.length) {
            sess.outerHTML = '<p class="empty" id="sessions">No sessions yet (ephemeral — clears on restart).</p>';
          } else if (sess.tagName === "UL") {
            sess.innerHTML = data.sessions.map((s) => {
              const href = runtime + "/sessions/" + encodeURIComponent(s.name);
              return '<li class="row"><a class="mono" href="' + href + '" target="_blank" rel="noopener">' +
                s.name + '</a>' + (s.role ? ' <span class="chip">' + s.role + '</span>' : '') +
                ' <span>' + s.lastAt + '</span></li>';
            }).join("");
          } else {
            location.reload();
          }
        }
        const ev = document.getElementById("events");
        if (ev && data.events && ev.tagName === "UL") {
          ev.innerHTML = data.events.map((e) => {
            return '<li class="row"><span class="mono">' + String(e.at).slice(11,19) +
              '</span> <strong>' + (e.action || e.kind) + '</strong> ' +
              (e.sessionName ? '<span class="mono">' + e.sessionName + '</span> ' : '') +
              (e.detail ? '<span>' + e.detail + '</span>' : '') + '</li>';
          }).join("");
        }
        const logsEl = document.getElementById("logs");
        if (logsEl && data.logs && logsEl.tagName === "PRE") {
          logsEl.innerHTML = data.logs.map((l) => {
            const cls = l.level === "error" ? "log-err" : "";
            const t = String(l.text).replace(/&/g,"&amp;").replace(/</g,"&lt;");
            return '<span class="' + cls + '">' + t + "\\n</span>";
          }).join("");
          logsEl.scrollTop = logsEl.scrollHeight;
        }
      } catch (_) { /* */ }
    }
    // ---- operator start panel ---------------------------------------------
    // Reads the three JSON routes and posts the form with the session cookie.
    // Without JS the form still submits (server-rendered project list).
    const op = {
      project: document.getElementById("start-project"),
      mr: document.getElementById("start-mr"),
      conv: document.getElementById("start-conversation"),
      prompt: document.getElementById("start-prompt"),
      form: document.getElementById("start-form"),
      result: document.getElementById("start-result"),
    };
    function derivedId() {
      const project = op.project ? op.project.value : "";
      const mr = op.mr && op.mr.value ? op.mr.value : "";
      if (!project) return "";
      if (mr) return mr + "-" + project;
      return new Date().toISOString().slice(0, 19).replace(/:/g, "-") + "-" + project;
    }
    function setResult(text, ok) {
      if (!op.result) return;
      op.result.textContent = text;
      op.result.className = ok ? "ok-good" : "ok-bad";
    }
    async function loadMrs() {
      if (!op.mr || !op.project) return;
      op.mr.innerHTML = '<option value="">loading…</option>';
      const id = op.project.value;
      if (!id) { op.mr.innerHTML = '<option value="">project only</option>'; return; }
      try {
        const res = await fetch("/api/operator/mrs?projectId=" + encodeURIComponent(id));
        const data = await res.json();
        if (!res.ok) {
          op.mr.innerHTML = '<option value="">list unavailable</option>';
          setResult("MR list unavailable: " + (data.error || res.status), false);
          return;
        }
        const rows = data.mrs || [];
        op.mr.innerHTML = '<option value="">project only</option>' + rows.map((m) => {
          const opt = document.createElement("option");
          opt.value = String(m.iid);
          opt.textContent = "!" + m.iid + " " + (m.title || "");
          return opt.outerHTML;
        }).join("");
      } catch (_) {
        op.mr.innerHTML = '<option value="">list unavailable</option>';
      }
    }
    async function loadPanel() {
      try {
        const res = await fetch("/api/operator/projects");
        const data = await res.json();
        if (op.project && res.ok && data.projects && data.projects.length) {
          op.project.innerHTML = data.projects.map((p) => {
            const opt = document.createElement("option");
            opt.value = String(p.id);
            opt.textContent = p.path;
            return opt.outerHTML;
          }).join("");
          await loadMrs();
        } else if (!res.ok) {
          setResult("Project list unavailable: " + (data.error || res.status), false);
        }
      } catch (_) { /* first paint stands */ }
      if (op.conv && !op.conv.dataset.custom) op.conv.value = derivedId();
    }
    if (op.project) op.project.addEventListener("change", async () => {
      await loadMrs();
      if (op.conv && !op.conv.dataset.custom) op.conv.value = derivedId();
    });
    if (op.mr) op.mr.addEventListener("change", () => {
      if (op.conv && !op.conv.dataset.custom) op.conv.value = derivedId();
    });
    const customize = document.getElementById("start-customize");
    if (customize && op.conv) customize.addEventListener("click", () => {
      op.conv.dataset.custom = "1";
      op.conv.readOnly = false;
      op.conv.focus();
    });
    if (op.form) op.form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const body = {
        projectId: op.project ? op.project.value : "",
        prompt: op.prompt ? op.prompt.value : "",
      };
      if (op.mr && op.mr.value) body.mrIid = Number(op.mr.value);
      if (op.conv && op.conv.value) body.conversationId = op.conv.value;
      setResult("Starting…", true);
      try {
        const res = await fetch("/api/operator/start", {
          method: "POST",
          headers: { "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify(body),
        });
        const data = await res.json();
        if (!res.ok) { setResult(data.error || ("start failed: " + res.status), false); return; }
        // The relay event list picks this up on the next 4s refresh.
        if (op.result) {
          op.result.className = "ok-good";
          op.result.textContent = data.action + " " + data.name + " ";
          if (data.sessionUrl) {
            const a = document.createElement("a");
            a.href = data.sessionUrl;
            a.textContent = "open session";
            a.target = "_blank";
            a.rel = "noopener";
            op.result.appendChild(a);
          }
        }
      } catch (err) {
        setResult("start failed: " + err, false);
      }
    });
    loadPanel();
    setInterval(refresh, 4000);
  </script>
</body>
</html>`;
}
