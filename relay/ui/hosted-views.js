// Hosted relay account views. Pure string builders: app.js renders and wires them.
const esc = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

const ownForm = (a, action) => `
  <form class="hosted-form" data-action="${action}" data-login="${esc(a.login)}" data-tenant="${esc(a.tenantId)}">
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
      <form class="hosted-form" data-action="request-slopkit" data-login="${esc(a.login)}" data-tenant="${esc(a.tenantId)}">
        <label>SlopKit runtime <select name="name">${(me.offered || []).map((o) =>
          `<option value="${esc(o.name)}">${esc(o.label)}</option>`).join("")}</select></label>
        <button type="submit">Request this runtime</button>
      </form>
      ${ownForm(a, "request-own")}
    </section>`).join("");
}

export function renderSettings(me) {
  return (me.accounts || []).filter((a) => a.state === "approved").map((a) => `
    <section class="panel">
      <h2>${esc(a.login)}</h2>
      <p>${runtimeText(a.runtime)}</p>
      ${ownForm(a, "set-own")}
      ${a.runtime && a.runtime.kind !== "none"
        ? `<button type="button" class="hosted-btn" data-action="remove-runtime" data-login="${esc(a.login)}" data-tenant="${esc(a.tenantId)}">Remove runtime</button>` : ""}
    </section>`).join("") || "<p>No approved accounts.</p>";
}

// `keep` leaves a tenant's own runtime alone: the form then sends nothing.
const runtimeSelect = (offered, selected, withOwn, withKeep = false) => `
  <select name="runtime">
    ${withKeep ? `<option value="keep"${selected === "keep" ? " selected" : ""}>Keep their own runtime</option>` : ""}
    <option value="">No runtime</option>
    ${withOwn ? `<option value="own"${selected === "own" ? " selected" : ""}>Their own runtime</option>` : ""}
    ${offered.map((o) => `<option value="${esc(o.id)}"${o.id === selected ? " selected" : ""}>${esc(o.label)} (${esc(o.host)})</option>`).join("")}
  </select>`;

export function renderAdmin(a) {
  const offered = a.offered || [];
  return `
    <section class="panel"><h2>Waitlist</h2>
      ${(a.waitlist || []).map((w) => `
        <form class="hosted-form row" data-action="approve" data-login="${esc(w.login)}"${w.accountId ? ` data-tenant="gh-${esc(w.accountId)}"` : ""}>
          <span class="mono">${esc(w.login)}</span>
          <span class="mono">${w.accountId ? `id ${esc(w.accountId)}` : "no account id: run the migration"}</span>
          <span>installed ${esc(w.createdAt)}</span>
          <span>${w.requestedRuntime === "own" ? `asks for own runtime ${esc(w.requestedRuntimeUrl)}` : w.requestedRuntime ? `asks for ${esc(w.requestedRuntime)}` : "no request"}</span>
          ${runtimeSelect(offered, w.requestedRuntime, w.requestedRuntime === "own")}
          ${w.accountId ? `<button type="submit">Approve</button>` : ""}
        </form>`).join("") || "<p>Nobody is waiting.</p>"}
    </section>
    <section class="panel"><h2>Invite before install</h2>
      <form class="hosted-form row" data-action="invite">
        <input name="login" required placeholder="GitHub login">
        ${runtimeSelect(offered, "", false)}
        <button type="submit">Invite</button>
      </form>
      ${(a.invites || []).map((i) => `
        <p class="row"><span class="mono">${esc(i.login)}</span> <span class="mono">${i.accountId ? `id ${esc(i.accountId)}` : "no account id: admits nobody"}</span> <span>${esc(i.runtime || "no runtime")}</span>
          <button type="button" class="hosted-btn" data-action="uninvite" data-login="${esc(i.login)}"${i.accountId ? ` data-tenant="gh-${esc(i.accountId)}"` : ""}>Uninvite</button></p>`).join("")}
    </section>
    <section class="panel"><h2>Tenants</h2>
      ${(a.tenants || []).map((t) => `
        <form class="hosted-form row" data-action="set-slopkit" data-login="${esc(t.login)}" data-tenant="${esc(t.id)}">
          <span class="mono">${esc(t.id)}</span>
          <span>${t.runtime.kind === "none" ? "no runtime" : `${esc(t.runtime.kind)}: ${esc(t.runtime.host)}`}${t.suspended ? " (suspended)" : ""}</span>
          ${t.runtime.kind === "own"
            ? runtimeSelect(offered, "keep", false, true)
            : runtimeSelect(offered, t.runtime.kind === "slopkit" ? `slopkit-${t.runtime.name}` : "", false)}
          <button type="submit">Set runtime</button>
          <button type="button" class="hosted-btn" data-action="remove-tenant" data-login="${esc(t.login)}" data-tenant="${esc(t.id)}">Remove</button>
        </form>`).join("") || "<p>No tenants.</p>"}
    </section>`;
}

/**
 * The request a hosted form or button sends, or null when it sends nothing
 * (an admin's "Keep their own runtime"). The relay decides on `tenantId`
 * (`gh-<account id>`), or the account id it names for a waitlist row or an
 * invite; `login` names a new invite, or an invite from before ids.
 */
export function hostedRequest(action, login, data, tenantId) {
  const runtime = data.get("runtime") || null;
  const account = tenantId ? { tenantId } : { login };
  const accountId = /^gh-[1-9][0-9]*$/.test(tenantId || "") ? Number(tenantId.slice(3)) : null;
  switch (action) {
    case "request-slopkit":
      return { path: "/api/hosted/onboarding", body: { ...account, runtime: { kind: "slopkit", name: data.get("name") } } };
    case "request-own":
      return { path: "/api/hosted/onboarding", body: { ...account, runtime: { kind: "own", url: data.get("url"), token: data.get("token") } } };
    case "set-own":
      return { path: "/api/hosted/runtime", body: { ...account, url: data.get("url"), token: data.get("token") } };
    case "remove-runtime":
      return { path: "/api/hosted/runtime/remove", body: account };
    case "approve":
      // A row from before ids cannot be approved: it names no account.
      return accountId ? { path: "/api/hosted/admin/approve", body: { accountId, runtime } } : null;
    case "invite":
      return { path: "/api/hosted/admin/invite", body: { login: data.get("login"), runtime } };
    case "uninvite":
      return { path: "/api/hosted/admin/uninvite", body: accountId ? { accountId } : { login } };
    case "set-slopkit":
      if (runtime === "keep") return null;
      return { path: "/api/hosted/admin/runtime", body: { tenantId, runtime } };
    case "remove-tenant":
      return { path: "/api/hosted/admin/remove", body: { tenantId } };
  }
  return null;
}

const HOSTED_VIEWS = new Set(["pending", "settings", "admin"]);

/**
 * Whether the console's timed refresh must wait: it re-renders the page and
 * would wipe a half-filled hosted form.
 */
export function pausesTimedRefresh(viewName, activeElement) {
  return HOSTED_VIEWS.has(viewName) || !!activeElement?.closest?.(".hosted-form");
}
