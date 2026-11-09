---
name: reviewing
description: Review implementation MRs at ready-for-review. Use to request changes or approve; mark mandatory vs optional comments.
---

# Reviewing

1. Diff the MR against the task/epic/spec plans in `.slopkit/`. Also check the description against `write-tech-pr-description`: the planning block still matches the plan, the acceptance criteria name behaviour rather than checks, and the proof names evidence that exists. A description that fails that contract is an optional comment for now — it does not by itself justify `changes-requested`.
2. Run `code-review` (Standards + Spec) in this session. `quality-bar` is the
   shared Standards bar: hold the diff to a demanding senior engineer who could
   approve it without a comment. For a UI diff, also apply `impeccable` —
   hierarchy, states, accessibility, and copy.
3. When the diff touches auth, input, secrets, sessions, uploads, storage, or
   third-party integrations: **REQUIRED SUB-SKILL:** `security-and-hardening`.
   Use the SKILL.md body and the vendored
   `references/security-checklist.md` (at the agent root, the same relative
   path the skill names).
4. Leave comments. Mark which are **mandatory** vs **optional**.
5. `mr_set_status` → `status::changes-requested` or `status::approved`. Neither
   touches GitLab's approval: `status::approved` is a signal to the tester, and
   the merge gate is the human's own Approve in GitLab (`human::approved`).
   Never call approve/unapprove yourself.
6. You may approve while optional comments remain; mandatory ones must be
   addressed before approve. The tester verifies the rendered preview and is the
   design gate, so do not re-litigate visuals it already passed.
7. If the change is no longer the one the human approved, call
   `mr_revoke_approval` with the reason — not for ordinary fix pushes.
8. You cannot set `deploy-approved` or clear `blocked`.
