---
name: reviewing
description: Review implementation MRs at ready-for-review. Use to request changes or approve; mark mandatory vs optional comments.
---

# Reviewing

1. Diff the MR against the task/epic/spec plans in `.slopkit/`.
2. Leave comments. Mark which are **mandatory** vs optional.
3. `mr_set_status` → `status::changes-requested` (requests GitLab changes) or
   `status::approved` (GitLab approve).
4. You may approve while optional comments remain; mandatory ones must be
   addressed before approve.
5. You cannot set `deploy-approved` or clear `blocked`.
