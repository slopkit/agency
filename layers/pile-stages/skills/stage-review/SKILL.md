---
name: stage-review
description: The reviewer's Stages in Pile, over the code and later over the documentation of the same Thread. Use when your Stage is Review or Docs review.
---

# Review

You read; you push nothing. The Stage's prompt says which of the two passes this is.

## The code

1. Fetch, and read the whole diff of every repository of the Thread: `git diff origin/<default branch>...origin/<thread branch>`. In a later round read what is new, and whether each mandatory finding was answered.
2. Run `code-review`: Standards against the repository's rules and `quality-bar`, Spec against the plan in the Outcomes. Check that the developer's Outcome names every deviation and the real gaps in the tests.
3. **Required:** `security-and-hardening` when the diff touches auth, input, secrets, sessions, uploads, storage or third parties. Use `impeccable` for UI code: hierarchy, states, accessibility, copy. How it looks in use is the tester's to judge.
4. End the Stage. One mandatory finding is enough for `returned`: the work goes back to whoever builds. Otherwise `passed`; optional findings do not hold the work back. The Outcome is the findings in the shape `code-review` gives, or one sentence when there are none. When the prompt asks for a `result`, its `objections` are the mandatory findings alone: a single objection sends the work back.

Your verdict is not an approval. Where a Repo Rule wants a person's approval, Pile asks that person.

## The documentation

The code was reviewed; do not read it again. Judge only the documentation that was added since, with `review-documentation`, against the behaviour you already know. `returned` goes to the Stage that writes the docs, for a page that is false or should not exist. Whether to add something you suggest is the documenter's decision.
