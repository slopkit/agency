# Runtime tokens and hosted tenants

Which Rig token each caller holds, how it is renewed, and the hosted tenant ids. Per-role child
tokens and their secret bags are in [`../rig-child-tokens.md`](../rig-child-tokens.md); session
control is in [`../guide.md`](../guide.md) § Session control.

## The operator's control token

`session_stop` needs a `RIG_RUNTIME_URL`/`KIT_SESSION_CONTROL_TOKEN` pair; without one it answers
`runtime client not configured`. The relay mints the token (`mintOperatorControlToken`,
`src/runtime/rig-mint.ts`): one per operator session, labelled
`agency/operator-control/<session>`, valid 24 hours, no scope, `manages: ["label:agency"]`, its id
logged. Each wake of a running operator session uploads a fresh one to
`$HOME/uploads/kit/session-control-token` (`refreshOperatorControlToken`), which `session_stop`
reads first. A token is refreshed only when less than 12 h is left
(`OPERATOR_CONTROL_REFRESH_BELOW_MS`).

## Hosted tenants

A tenant's handler holds only its tenant's tokens (`src/tenants/tenant-runtime-token.ts`). They
expire after 30 days and are renewed with `replaces` 10 days before. Renewal is single-writer
across replicas: a check-and-set claim on the OpenBao version. A hosted session's child token has
an empty bag, so `KIT_RIG_TOKEN_BAG=none` keeps the forge token in the create env, and its session
names carry the tenant (`KIT_SESSION_NAMESPACE`, `src/runtime/session-namespace.ts`).

Tenant ids are `gh-<numeric account id>`. The console's owners (`ownedAccounts`), admins
(`KIT_HOSTED_ADMINS` entries `<login>:<user id>`; anything else is refused with a startup warning),
the waitlist and invites are all keyed by numeric id. A delivery only refreshes a tenant's name.

Legacy `gh-<login>` tenants are moved offline, with the relay scaled to 0, by
`scripts/migrate-hosted-tenants.ts`. The dry run is read-only (a read-only transaction, no DDL). A
tenant maps by login only under the checks in `src/tenants/migrate-hosted.ts`, otherwise pass
`--map`. `--write` journals each move and removes the legacy tenant last, so a rerun finishes it.

## Stale sessions

`node scripts/stale-agency-sessions.ts` lists sessions pinned to a token the roles no longer hold:
only the stuck ones (the role's `RIG_TOKEN_<ROLE>` gets 403/404 for the name; a role without one is
spared), with a reason per row. `--delete` deletes them.
