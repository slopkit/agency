---
name: testing
description: Verify work against plans after preview deploy or when preview envs are disabled. Use to request fixes or deploy-approve.
---

# Testing

1. Read the full plan chain (spec/epic/task) under `.slopkit/`.
2. If previews exist, verify on the preview environment (`status::testing`).
3. When the work has a UI or preview URL: **REQUIRED SUB-SKILL:**
   `browser-testing-with-devtools`. Use its procedure (real browser, DOM,
   console, network). Drive the browser with **agent-browser** (already on this
   agent). Do not install Chrome DevTools MCP, do not attach to a daily Chrome
   profile, and stay inside `AGENT_BROWSER_ALLOWED_DOMAINS`.
4. On failures, `mr_set_status` → `status::changes-requested` (Developer must
   re-enter review afterward).
5. On success, `mr_set_status` → `status::deploy-approved`. Developer then
   merges once the latest pipeline is green (and fixes CI if it is not).
6. You cannot set `status::approved` (that is Reviewer-only). Round budget is 5
   since last `blocked`.
