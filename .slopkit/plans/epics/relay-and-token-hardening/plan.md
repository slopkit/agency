---
title: Harden kit-relay auth and shrink agent token blast radius
status: status::draft
kind: epic
mr_iid: 4
---

# Harden kit-relay auth and shrink agent token blast radius

**What to build:** Nobody on the internet can drive Agency by POSTing a fake GitLab event. The relay dashboard is not a public ops console. Agent sessions cannot push `main`, cannot treat the GitLab PAT as a raw shell secret, and cannot read every `roles/*` page in `slopkit/kit-memory`. Leftover `dev-agency/test-*` projects from failed daily cleanup are gone and the tokens copied onto them are rotated.

**Blocked by:** None. Can start immediately.

**Source:** 2026-09-19 security review. Findings C1, C2, C5, H1–H5, H9, M1, M6, M7.

## Delivery shape

- Size: large
- Shape: epic + tasks (at most 3 when this MR merges)
- Rationale: one product (Agency) but three shippable slices that do not need to land together.

## Suggested tasks (scaffolder: follow this, do not fan out)

1. **Relay fail-closed.** Verify `X-Gitlab-Token` on `POST /hooks/gitlab` with a timing-safe compare. Refuse to start if the secret is empty in production. Set `KIT_WEBHOOK_URL` on the relay pod so `ensureWebhook` never uses `Host`. Put SSO or a shared secret in front of `GET /` and `GET /api/state`. Cap request body size. Do not echo GitLab API bodies to the caller.
2. **Session privilege.** `git_push_branch` must refuse the default branch when an MR is in play. Do not put `GITLAB_TOKEN` in generic session env; keep it inside tool closures. Sparse-checkout or prefix-mount kit-memory so a session only sees `shared/` and `roles/<this-role>/`. Prefer the role PAT over `GITLAB_GROUP_ACCESS_TOKEN` for memory.
3. **Cleanup and CI inheritance.** Fix the failing daily cleanup so `slopkit/dev-agency/test-*` archives and then deletes. Document or script the GitLab group changes humans must apply: protect group secrets, mask `FLUE_DATABASE_URL` (or remove it from CI), disable fork-in-parent pipelines, enable inbound job-token allowlists, turn off Auto DevOps on `kit-memory`, protect `analytics` `main`.

## Out of scope

- Rig sandbox / NetworkPolicy (epic on `slopkit/rig`).
- Push cluster-admin kubeconfig (epic on `slopkit/push`).
- Roast, analytics panel, ui XSS.
- Writing exploit PoCs or posting forged webhooks at production.

## Files (starting points)

- `relay/server.ts` — webhook handler, dashboard, `/api/state`, `webhookHookUrl`, `ensureWebhook`.
- `relay/web.ts`, `relay/observability.ts` — public HTML/JSON.
- `deploy.nix` — `sso.enable = false`, missing `KIT_WEBHOOK_URL`.
- `src/cli/ensure-webhook.ts`, `src/gitlab/client.ts` — hook registration.
- `src/tools/gitlab-actions.ts` — `resolvePushBranch` / `git_push_branch`.
- `src/tools/acl.ts`, `src/agents/shared.ts` — token in sandbox env.
- `src/memory/gitlab-api.ts`, `src/memory/repo.ts`, `src/memory/paths.ts`.
- `scripts/cleanup-projects.ts`, `scripts/remove-archived-projects.ts`, `.gitlab-ci.yml` daily cleanup.

## Acceptance

- [ ] Unauthenticated `POST /hooks/gitlab` returns 401 when the token is missing or wrong. Tests cover empty secret fail-closed.
- [ ] Relay pod env includes a pinned `KIT_WEBHOOK_URL`. Host header cannot change the registered hook URL.
- [ ] `GET /` and `GET /api/state` are not world-readable (SSO, shared secret, or both).
- [ ] `git_push_branch` with `branch: "main"` (or `$CI_DEFAULT_BRANCH`) fails when `mrIid > 0`.
- [ ] Memory checkout cannot list another role's tree. Path `..` stays rejected.
- [ ] Daily cleanup archives leftover `test-*` projects again. Plan notes which tokens to rotate after cleanup (do not put values in the plan).
- [ ] Tests are for the secure behavior. No exploit scripts in the tree.

## Verify

- Unit tests around webhook compare, `webhookHookUrl`, `resolvePushBranch`, memory path/checkout.
- Integration: existing workflow tests still pass; add a case that a hook without the token is rejected.
