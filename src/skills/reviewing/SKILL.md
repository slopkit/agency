---
name: reviewing
description: Review implementation MRs at ready-for-review. Use to request changes or approve; mark mandatory vs optional comments.
---

# Reviewing

1. Diff the MR against the task/epic/spec plans in `.slopkit/`.
2. Run `code-review` (Standards + Spec) in this session.
3. When the diff touches auth, input, secrets, sessions, uploads, or
   third-party integrations: **REQUIRED SUB-SKILL:** `security-and-hardening`.
   Use the SKILL.md body. The pack's `../../references/security-checklist.md` is
   not fetched — do not look for it.
4. Leave comments. Mark which are **mandatory** vs optional.
5. `mr_set_status` → `status::changes-requested` (requests GitLab changes) or
   `status::approved` (GitLab approve).
6. You may approve while optional comments remain; mandatory ones must be
   addressed before approve.
7. You cannot set `deploy-approved` or clear `blocked`.
