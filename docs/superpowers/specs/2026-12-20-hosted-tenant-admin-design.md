# Hosted relay: tenant admin and runtime choice

Status: approved design, 2026-12-20. Applies only to the hosted relay
(`KIT_HOSTED=1`, `relay.cloud.slopkit.dev`).

## Goal

Approving accounts and adding them ahead of their install, from the console
instead of `scripts/tenants.ts` over a port-forward. Accounts choose where
their agents run, but nothing runs on SlopKit's runtimes (agentix) unless an
admin put it there.

## Today

- An installation by an invited login makes tenant `gh-<login>`
  (`admitAccount`, `src/tenants/hosted.ts`). Any other installation lands on
  the waitlist.
- `scripts/tenants.ts invite | uninvite | waitlist | put-runtime` manage this
  from a checkout with the relay's database DSN.
- A tenant has no runtime until `put-runtime`; until then its wakes start
  nothing.
- The console signs people in with the App's GitHub OAuth client. It has no
  notion of an admin or of a tenant owner.

## Roles

- **Admin:** a GitHub login listed in `KIT_HOSTED_ADMINS` (comma-separated,
  case-insensitive), set in `deploy-cloud.nix`. Admins use the console view
  `#/admin` and may act on any tenant.
- **Owner of `gh-<login>`:** for a user account, that user. For an
  organization, its owners: the relay asks GitHub with the signed-in person's
  own token (`GET /user/memberships/orgs/<org>`, `state: active`,
  `role: admin`). The GitHub App needs the Organization permission
  "Members: read" for that call to work with user tokens. Adding it to an
  existing App makes each organization accept the new permission; until it
  does, that organization has no owners (the membership call answers 403).
  Members who are not owners are refused. A GitHub rate limit (429, or 403
  with `x-ratelimit-remaining: 0` or `retry-after`) is a 503. `GET me` lists
  the person's admin memberships once per request
  (`GET /user/memberships/orgs?state=active`, paginated). The answer is not
  cached across requests.
- The `/api/hosted/*` routes answer 404 unless the console signs in with
  GitHub (`KIT_CONSOLE_FORGE=github`).
- Everyone signs in through the existing console session. Every write is a
  POST behind the console's existing same-origin checks. The routes are
  `/api/hosted/*`: `GET me`; `POST onboarding`, `runtime`, `runtime/remove`;
  `GET admin`; `POST admin/approve`, `admin/invite`, `admin/uninvite`,
  `admin/runtime`, `admin/remove`.

## Runtimes

Two kinds of runtime registration:

- **SlopKit runtimes:** the list in `KIT_HOSTED_RUNTIMES`, JSON
  `[{ "name", "label", "url", "tokenRef", "triggerTokenRef"? }]`, with tokens
  as references (e.g. `bao://platform/runtime/shared#token`). These run on
  agentix. The first entry is `rig-runtime.slopkit.dev`.
- **Own runtime:** a URL and token the owner supplies.

A tenant has at most one runtime at a time: the registration named
`slopkit-<entry name>` for a SlopKit runtime or `own`, which is also its
default runtime. A tenant record keeps which
SlopKit runtime it uses by copying that entry's url and references; the token
itself is never shown to the tenant.

### Who may set what

| Action | Before approval (waitlist) | After approval |
|---|---|---|
| Request a SlopKit runtime | account owner (a wish, no effect) | nobody but an admin |
| Attach a SlopKit runtime | admin, when approving | admin only |
| Set own runtime | account owner | owner, any time |
| Remove the runtime | – | owner or admin |

- An owner may move from a SlopKit runtime to their own, never back. An
  owner's settings show a SlopKit runtime read-only, as "Set by SlopKit".
- An admin's "Add account" (invite before install) carries a runtime choice.
  It counts as the admin's approval; the runtime is attached when the install
  event makes the tenant, and only then. An existing tenant keeps its runtime.
  The invite's runtime is used once: admission, approval and an uninstall
  clear it, so a reinstall is admitted without a runtime. Inviting a login
  that is already on the waitlist answers 409 `already waiting; use Approve`.

### Own runtime checks

Before saving, the relay refuses an own runtime whose URL

- is not `https`;
- has a host equal to the host of any `KIT_HOSTED_RUNTIMES` entry, or equal
  to or under that host's registrable domain (its last two labels, e.g.
  `slopkit.dev`);
- resolves to any address in `KIT_HOSTED_BLOCKED_NETS` (CIDRs; the deploy sets
  agentix's public address `51.255.95.233/32`) or in a private, loopback,
  link-local or unique-local range, which are always blocked.

It then calls `GET <url>/v1/sessions` with the token and requires a 2xx, with
a short timeout and no redirects. The token is written to OpenBao at
`secret/tenant/gh-<login>/runtime/own` (field `token`) and the registration
stores `bao://tenant/gh-<login>/runtime/own#token`. The relay's database never
holds a tenant token.

A request made before approval with an own runtime is checked the same way and
stored the same way; approval attaches it.

The relay checks the resolved addresses when it saves the runtime, not on each
wake. A runtime whose DNS later moves onto a blocked network is not caught;
`#/admin` shows every tenant's runtime host so an admin can see it.

## Console

### Pending page

A signed-in person who owns a waitlisted account, and no approved tenant, sees
"Waiting for approval" for that account. From there they can choose a SlopKit
runtime to request, or enter their own (URL and token). They can change the
choice until approval.

### Settings (owners)

For each tenant the person owns: the current runtime (name, host, SlopKit or
own); a form to set or replace their own runtime; a button to remove it.

### `#/admin` (admins)

- **Waitlist:** login, installation id, installed at, the requested runtime.
  Approve takes a runtime (SlopKit entry, the requested own runtime, or none);
  the dropdown starts on the request.
- **Invites:** logins invited before install, with their runtime; add and
  remove.
- **Tenants:** id, runtime and its host, suspended. Set runtime (SlopKit entry
  or none), uninvite, remove (with confirmation).

## Data

- `agency_hosted_invite` gains `runtime text null`: the SlopKit runtime name
  an admin chose ahead of install.
- `agency_hosted_waitlist` gains `requested_runtime text null` (a SlopKit
  runtime name or `own`). An own runtime requested before approval is stored
  as a runtime registration on a tenant record only at approval; until then
  its URL sits in `requested_runtime_url text null` and its token in OpenBao.
- Migrations are additive (`alter table … add column if not exists`), like the
  store's existing schema code.

## Code

- `src/tenants/hosted.ts`: `hostedRuntimesFromEnv`, `hostedAdmins`;
  `admitAccount(store, app, login, runtime?)`; attaching a runtime sets it as
  the tenant's default.
- `src/tenants/runtime-check.ts` (new): the URL, host and address checks, and
  the authenticated probe. DNS lookup and fetch are injected for tests.
- `src/tenants/secrets.ts`: `put(ref, value)` on the OpenBao store, used only
  for own runtime tokens.
- `src/tenants/store.ts`: the new columns and their getters and setters.
- `relay/console/hosted-admin.ts` (new): who-may-do-what, and the JSON routes
  `/api/hosted/*`. `app.ts` only routes
  to it, and only when hosted.
- Console front end: the views `#/pending`, `#/settings` and `#/admin` in the
  existing app.
- `scripts/tenants.ts invite <login> [--runtime slopkit-<name>]`; an id that
  `KIT_HOSTED_RUNTIMES` does not offer exits 2.
- `deploy-cloud.nix`: `KIT_HOSTED_ADMINS`, `KIT_HOSTED_RUNTIMES`,
  `KIT_HOSTED_BLOCKED_NETS`.
- nix-configs `kubenix/services/openbao.nix`: role `kit-relay-cloud` gets
  `create` and `update` on `secret/data/tenant/*` (one MR there, applied live
  as `admin` too), and the shared runtime's token goes to
  `secret/platform/runtime/shared`.

## Errors

- Not hosted: every new route answers 404.
- Signed out: 401. Signed in without the right: 403, with no detail on other
  tenants.
- A refused own runtime: 422 naming the failed check (scheme, SlopKit host,
  blocked address, probe status).
- OpenBao or GitHub unavailable: 503; nothing is half-saved (the token is
  written before the registration, and a failed registration leaves an unused
  secret, not a reference to a missing one).

## Tests

- Roles: admin; user-account owner; org owner; org member refused; another
  account refused. GitHub stubbed.
- Policy table: each row above, including an owner choosing a SlopKit runtime
  after approval (403) and moving from SlopKit to own (allowed).
- Own runtime checks: http refused; SlopKit host refused; blocked CIDR,
  private and loopback addresses refused; probe failure refused; success
  writes the secret and stores only the reference.
- Admission: approve with a SlopKit runtime, with the requested own runtime,
  and with none; an invite carrying a runtime gets it at install.
- Routes: 404 when not hosted, 401, 403.

## Out of scope

Billing, usage limits, more than one runtime per tenant, editing the SlopKit
runtime list from the page, re-checking an own runtime's DNS on each wake.
