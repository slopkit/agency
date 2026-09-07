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
.ok-bad { color: #fca5a5; }
.ok-good { color: #a3e635; }
`;

function esc(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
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
    <form class="token-form" id="token-form">
      <label>Rig API token (stored in this browser)
        <input id="rig-token" type="password" autocomplete="off" placeholder="RIG_RUNTIME_TOKEN" />
      </label>
      <button type="submit" class="btn">Save</button>
    </form>
    <p class="hero-lede" style="margin-top:0;font-size:0.85rem">Saved token is used when you open a Rig session Logs page (paste there too if needed).</p>
    <div class="grid">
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
    const KEY = "rig-runtime-token";
    const input = document.getElementById("rig-token");
    input.value = localStorage.getItem(KEY) || "";
    document.getElementById("token-form").addEventListener("submit", (e) => {
      e.preventDefault();
      localStorage.setItem(KEY, input.value.trim());
    });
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
    setInterval(refresh, 4000);
  </script>
</body>
</html>`;
}
