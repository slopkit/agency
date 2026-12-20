// Hosted relay account views. Pure string builders: app.js renders and wires them.
const esc = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

const ownForm = (login, action) => `
  <form class="hosted-form" data-action="${action}" data-login="${esc(login)}">
    <label>Runtime URL <input name="url" type="url" required placeholder="https://rig.example.com"></label>
    <label>Runtime token <input name="token" type="password" required autocomplete="off"></label>
    <button type="submit">Use my runtime</button>
  </form>`;

const runtimeText = (r) => !r || r.kind === "none"
  ? "No runtime: agents do not start."
  : r.kind === "slopkit"
  ? `SlopKit runtime <b>${esc(r.name)}</b> (${esc(r.host)}). Set by SlopKit.`
  : `Your runtime at <b>${esc(r.host)}</b>.`;

export function renderPending(me) {
  return (me.accounts || []).filter((a) => a.state === "pending").map((a) => `
    <section class="panel">
      <h2>${esc(a.login)}: Waiting for approval</h2>
      <p>SlopKit approves new accounts by hand. Choose where your agents should run; you can change it until approval.</p>
      ${a.request?.runtime ? `<p>Requested: <b>${esc(a.request.runtime === "own" ? `your runtime at ${a.request.url}` : a.request.runtime)}</b></p>` : ""}
      <form class="hosted-form" data-action="request-slopkit" data-login="${esc(a.login)}">
        <label>SlopKit runtime <select name="name">${(me.offered || []).map((o) =>
          `<option value="${esc(o.name)}">${esc(o.label)}</option>`).join("")}</select></label>
        <button type="submit">Request this runtime</button>
      </form>
      ${ownForm(a.login, "request-own")}
    </section>`).join("");
}

export function renderSettings(me) {
  return (me.accounts || []).filter((a) => a.state === "approved").map((a) => `
    <section class="panel">
      <h2>${esc(a.login)}</h2>
      <p>${runtimeText(a.runtime)}</p>
      ${ownForm(a.login, "set-own")}
      ${a.runtime && a.runtime.kind !== "none"
        ? `<button type="button" class="hosted-btn" data-action="remove-runtime" data-login="${esc(a.login)}">Remove runtime</button>` : ""}
    </section>`).join("") || "<p>No approved accounts.</p>";
}

const runtimeSelect = (offered, selected, withOwn) => `
  <select name="runtime">
    <option value="">No runtime</option>
    ${withOwn ? `<option value="own"${selected === "own" ? " selected" : ""}>Their own runtime</option>` : ""}
    ${offered.map((o) => `<option value="${esc(o.id)}"${o.id === selected ? " selected" : ""}>${esc(o.label)} (${esc(o.host)})</option>`).join("")}
  </select>`;

export function renderAdmin(a) {
  const offered = a.offered || [];
  return `
    <section class="panel"><h2>Waitlist</h2>
      ${(a.waitlist || []).map((w) => `
        <form class="hosted-form row" data-action="approve" data-login="${esc(w.login)}">
          <span class="mono">${esc(w.login)}</span>
          <span>installed ${esc(w.createdAt)}</span>
          <span>${w.requestedRuntime === "own" ? `asks for own runtime ${esc(w.requestedRuntimeUrl)}` : w.requestedRuntime ? `asks for ${esc(w.requestedRuntime)}` : "no request"}</span>
          ${runtimeSelect(offered, w.requestedRuntime, w.requestedRuntime === "own")}
          <button type="submit">Approve</button>
        </form>`).join("") || "<p>Nobody is waiting.</p>"}
    </section>
    <section class="panel"><h2>Invite before install</h2>
      <form class="hosted-form row" data-action="invite">
        <input name="login" required placeholder="GitHub login">
        ${runtimeSelect(offered, "", false)}
        <button type="submit">Invite</button>
      </form>
      ${(a.invites || []).map((i) => `
        <p class="row"><span class="mono">${esc(i.login)}</span> <span>${esc(i.runtime || "no runtime")}</span>
          <button type="button" class="hosted-btn" data-action="uninvite" data-login="${esc(i.login)}">Uninvite</button></p>`).join("")}
    </section>
    <section class="panel"><h2>Tenants</h2>
      ${(a.tenants || []).map((t) => `
        <form class="hosted-form row" data-action="set-slopkit" data-login="${esc(t.login)}">
          <span class="mono">${esc(t.id)}</span>
          <span>${t.runtime.kind === "none" ? "no runtime" : `${esc(t.runtime.kind)}: ${esc(t.runtime.host)}`}${t.suspended ? " (suspended)" : ""}</span>
          ${runtimeSelect(offered, t.runtime.kind === "slopkit" ? `slopkit-${t.runtime.name}` : "", false)}
          <button type="submit">Set runtime</button>
          <button type="button" class="hosted-btn" data-action="remove-tenant" data-login="${esc(t.login)}">Remove</button>
        </form>`).join("") || "<p>No tenants.</p>"}
    </section>`;
}
