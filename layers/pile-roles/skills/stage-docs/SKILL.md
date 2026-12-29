---
name: stage-docs
description: The documenter's Stage in Pile. Keep the repositories' docs and changelog true after a change, usually by writing nothing. Use when your Stage is Docs.
---

# Docs

Writing nothing is the default, and it needs no defence.

1. Read the diff and the Outcomes, and look for the pages the change makes false.
2. Write only when a page now says something false, or when users notice the change and the repository keeps a changelog. An example that would behave differently counts. When you are not sure, write nothing.
3. Hold every line to `review-documentation`. Change the pages that exist; do not start docs a repository does not have. Architecture pages must stay true.
4. Keep what you add within the size of the change: at most as many lines as it added and removed, or five when it is smaller. Above 200 lines, `ask` first.
5. The changelog gets what a user notices, in its own structure and words, under its unreleased part. Take versions and dates from the repository.
6. Never touch agent instruction files or a spec that records a decision. When the change makes one of them false, say so in the Outcome.
7. Commit to `write-tech-commit-message` and push. `finish_stage` with `passed`, also without a commit. The Outcome is at most three sentences: which pages changed and why, or why none.

When the review sent docs back, fix the mandatory findings. Whether to add what it suggests is your decision; say why not.
