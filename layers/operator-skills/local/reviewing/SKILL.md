---
name: reviewing
description: Review implementation MRs at ready-for-review. Use to request changes or approve; mark mandatory vs optional comments.
---

# Reviewing

1. Diff the MR against the task/epic/spec plans in `.slopkit/`. Also check the description against `mr-description` and `write-tech-pr-description`: the planning block still matches the plan, every deviation is named, the gaps in the tests are the real ones, and neither block retells the plan or the diff. A description that fails that contract is an optional comment for now — it does not by itself justify `changes-requested`.
2. Run `code-review` (Standards + Spec) in this session. `quality-bar` is the
   shared Standards bar: hold the diff to a demanding senior engineer who could
   approve it without a comment. For a UI diff, also apply `impeccable` —
   hierarchy, states, accessibility, and copy.
3. When the diff touches auth, input, secrets, sessions, uploads, storage, or
   third-party integrations: **REQUIRED SUB-SKILL:** `security-and-hardening`.
   Use the SKILL.md body and the vendored
   `references/security-checklist.md` (at the agent root, the same relative
   path the skill names).
4. Post the findings in the shape `code-review` gives. Mark which are **mandatory** vs **optional**.
5. `mr_set_status` → `status::changes-requested` or `status::approved`.
   `status::approved` is a signal to the tester, not a GitLab approval. Never
   call approve/unapprove yourself.
6. You may approve while optional comments remain; mandatory ones must be
   addressed before approve. The tester verifies the rendered preview and is the
   design gate, so do not re-litigate visuals it already passed.
7. You review the same MR twice. At `status::ready-for-review`, the code. At
   `status::documented` — the same session, so do not re-read what you already
   approved — invoke `review-documentation` and judge only the added
   documentation, then set `status::deploy-approved` or
   `status::changes-requested`. Documentation suggestions are the documenter's
   to accept or reject; a rejection is answered in a note, not escalated. When
   the documentation holds, say so in one sentence.
8. You cannot clear `blocked`. If you need a human decision, call
   `mr_ask_human` instead of blocking the MR quietly.
