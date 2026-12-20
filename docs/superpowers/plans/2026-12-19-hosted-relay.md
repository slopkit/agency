# Hosted relay: relay.cloud.slopkit.dev

Step 6 of `docs/superpowers/specs/2026-12-19-multi-forge-github-design.md`. Decided with the user on 2026-12-19:

- **Host.** `relay.cloud.slopkit.dev`, a second Push app on agentix next to `relay.slopkit.dev`. Same image, own namespace (`kit-relay-cloud`), own database.
- **GitHub App.** One public App owned by the `slopkit` org, created from a manifest. Its id, private key, webhook secret and OAuth client live in OpenBao, never in CI variables.
- **Onboarding.** Invite only. Installing the App creates a tenant only for an account on the allow-list. Every other installation is recorded as a waitlist entry and gets no agents.

Everything else follows the spec: tenants bring their own model keys and Rig runtime, secrets are `bao://` references, and the merge decision stays with the forge.

## What changes

### H1. Hosted mode in the relay

`KIT_HOSTED=1` turns a relay into the hosted one.

- There is no env tenant. `registry.ts` serves stored tenants only, and the env handler at `/hooks/gitlab` and `/hooks/github` answers 404.
- One App, one webhook URL: `POST /hooks/github/app`. The relay checks `X-Hub-Signature-256` against the App's webhook secret (`KIT_GITHUB_APP_WEBHOOK_SECRET_REF`, a `bao://` reference).
- An `installation` event (`created`, `deleted`, `suspend`, `unsuspend`) or an `installation_repositories` event is about the account in `installation.account.login`:
  - **On the allow-list** (`agency_hosted_invite`): `created` puts tenant `gh-<login>` with one GitHub connection `github`. Its identity is the App (`appId` from `KIT_GITHUB_APP_ID`, key `KIT_GITHUB_APP_KEY_REF`), in mode `single`. `deleted` removes the tenant. Suspend and unsuspend mark it.
  - **Not on the list:** the installation is stored in `agency_hosted_waitlist` (login, installation id, time). Nothing else happens.
- Every other event (issues, pull requests, comments, reviews, checks) goes to the tenant whose installation sent it (`installation.account.login` → `gh-<login>`). It reaches the same per-connection handler `/hooks/github/<id>` builds today. A delivery from an account with no tenant gets 202 and wakes nothing.
- `scripts/tenants.ts` gains `invite <login>`, `uninvite <login>` and `waitlist`. Inviting an account that already installed the App creates its tenant at once from the waitlist row.
- A tenant has no runtime until one is registered (`put-runtime`). Until then every wake for it answers that the tenant has no Rig runtime, and nothing starts.

Proof: router tests with recorded `installation` and `issues` deliveries for an invited and an uninvited account, and a store test for the invite and waitlist tables.

### H2. The second deployment

- `deploy-cloud.nix`:
  - `app.name = "kit-relay-cloud"`, `domain = "relay.cloud.slopkit.dev"`.
  - `KIT_HOSTED=1`, `KIT_FORGE=github`, `KIT_CONSOLE_FORGE=github`.
  - The App's settings as `bao://platform/github-app#…` references.
  - `BAO_ADDR`, and `BAO_K8S_ROLE=kit-relay-cloud`.
  - Its own Postgres database.
- `.gitlab-ci.yml` gets `deploy-cloud` and `wait-cloud` jobs that extend the Push component's `.push:deploy` and `.push:wait` with `DEPLOY_NIX: deploy-cloud.nix`. The component's fixed job names would merge a second include into the first.
- `AGENTS.md` drops "never name a hosted relay": public docs still lead with self-hosting, and name the hosted relay as the other option.

### H3. OpenBao role

Role `kit-relay-cloud` binds SA `default` in namespace `kit-relay-cloud`. Policy: read `secret/data/tenant/*` and `secret/data/platform/github-app`. The admin login writes it on the running server (self-init does not run again), and `kubenix/services/openbao.nix` mirrors it.

### H4. The GitHub App

A manifest (name "SlopKit Agency", public). Its settings:

- **Webhook:** `https://relay.cloud.slopkit.dev/hooks/github/app`.
- **Callback:** `https://relay.cloud.slopkit.dev/auth/callback`, with "request user authorization during installation" turned off.
- **Permissions:** contents, issues, pull requests and checks (write), metadata, actions and commit statuses (read), and workflows only if a role needs it.
- **Events:** installation, issues, issue comment, pull request, pull request review and comment, push, check suite and run, workflow run.

The user opens one link while signed in to `slopkit` and clicks Create. The code GitHub returns is exchanged through `POST /app-manifests/{code}/conversions`. The id, slug, PEM, webhook secret and client id and secret go straight into `secret/platform/github-app` through the admin login, and are never printed.

### H5. DNS

A DNS-only (not proxied) record for `relay.cloud.slopkit.dev` pointing at agentix. Cloudflare's universal certificate does not cover a second-level name, so cert-manager issues the certificate instead. DNS on `slopkit.dev` is managed by hand, so the user creates the record.

## Order

H1 and H3 run in parallel. H2 needs H1. H5 comes before the first deploy-cloud run. H4 comes last, once the webhook URL answers.
