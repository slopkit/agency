---
name: testing
description: Verify work against plans after preview deploy or when preview envs are disabled. Use to request fixes or deploy-approve.
---

# Testing

1. Read the full plan chain (spec/epic/task) under `.slopkit/`. Verify each acceptance criterion in the MR description on the preview; when a criterion cannot be exercised, say which one and what was checked instead. Flag a `Proof` entry that claims something the preview does not show.
2. If previews exist, verify on the preview environment (`status::testing`).
3. When the work has a UI or preview URL: **REQUIRED SUB-SKILL:**
   `browser-testing-with-devtools`. Use its procedure (real browser, DOM,
   console, network). Drive the browser with **agent-browser** (already on this
   agent). Do not install Chrome DevTools MCP, do not attach to a daily Chrome
   profile, and stay inside `AGENT_BROWSER_ALLOWED_DOMAINS`.
4. **UI design gate.** You are the human in the UI loop — no human is available
   in this automated flow — so the design decision is yours. When the work has a
   UI or preview URL, run `impeccable critique` (and `audit`) against the
   preview in `agent-browser`, then compare the result to `PRODUCT.md`/
   `DESIGN.md` and the plan. If the UI is not up to that standard,
   `mr_set_status` → `status::changes-requested` with specific **mandatory**
   comments naming what to fix. The developer fixes and returns. Only a passing
   UI gets `deploy-approved`.
5. On failures, `mr_set_status` → `status::changes-requested` (Developer must
   re-enter review afterward).
6. On success, `mr_set_status` → `status::deploy-approved`. The merge then also
   needs the human's own approval in GitLab: you never approve an MR, and a
   merge without `human::approved` is refused.
7. You may revoke a stale human approval with `mr_revoke_approval` (with the
   reason) when what you tested is no longer what was approved.
8. You cannot set `status::approved` (that is Reviewer-only). Round budget is 10
   since last `blocked`.
