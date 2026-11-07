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
4. On failures, `mr_set_status` → `status::changes-requested` (Developer must
   re-enter review afterward).
5. On success, `mr_set_status` → `status::deploy-approved`. The merge then also
   needs the human's own approval in GitLab: you never approve an MR, and a
   merge without `human::approved` is refused.
6. You may revoke a stale human approval with `mr_revoke_approval` (with the
   reason) when what you tested is no longer what was approved.
7. You cannot set `status::approved` (that is Reviewer-only). Round budget is 10
   since last `blocked`.
