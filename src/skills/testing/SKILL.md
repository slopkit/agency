---
name: testing
description: Verify work against plans after preview deploy or when preview envs are disabled. Use to request fixes or deploy-approve.
---

# Testing

1. Read the full plan chain (spec/epic/task) under `.slopkit/`.
2. If previews exist, verify on the preview environment (`status::testing`).
3. On failures, `mr_set_status` → `status::changes-requested` (Developer must
   re-enter review afterward).
4. On success, `mr_set_status` → `status::deploy-approved`.
5. You cannot set `status::approved` (that is Reviewer-only). Round budget is 5
   since last `blocked`.
