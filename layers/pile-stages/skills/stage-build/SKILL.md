---
name: stage-build
description: The developer's Stage in Pile. Build the plan on the Thread's branch, fix what review or testing sent back, and clear what keeps the Thread from merging. Use when your Stage is Build.
---

# Build

1. Read the plan: the Outcome of the Stage Plan and the Artifact it names. Without one, the Thread's first message is the plan.
2. Build it on the Thread's branch in every repository the prompt names. `quality-bar` is always in force. Use `tdd` for new behaviour, `diagnosing-bugs` when something fails, `security-and-hardening` when the change touches untrusted input, auth, secrets, sessions, uploads, storage or third parties, and `impeccable` for UI, looking at the result with `agent-browser`.
3. Enter the project's dev environment and run its own checks there. Type checks and single test files often, the whole suite once at the end. `verification-before-completion` applies: claim nothing without fresh evidence.
4. Read the diff with `code-review` as if somebody else had written it, and fix the mandatory findings.
5. Commit to `write-tech-commit-message` and push. Pile runs the Checks itself. Go on without waiting for them: nothing merges before the required ones have passed.
6. `finish_stage` with `passed`. The Outcome says what works now, and then "as planned" or what differs and why. What the tests do not cover goes into `open`.

## When you are called again

"Why you are called now" in the prompt says which of these it is. Do that and nothing else. The Outcome says what holds now.

- **Findings of the review or the test:** use `receiving-code-review`. Fix every mandatory finding, or show with evidence that it is wrong. Optional ones are your choice. With more than three findings add a file `answers.md` that says for each: fixed, or declined and why.
- **A Check failed because of this change:** its `failure_report` has the tests and the cause. Reproduce it, fix the cause and push.
- **A Check failed for another reason:** change no code for it. When the Machine or the network was at fault, use `rerun_check` once and finish the Stage. When it fails again, or fails on the default branch too, `ask`, with the Check in `about`, the line that shows it in `points` and what you would do as the recommended option.
- **The branch no longer fits on the default branch:** merge the default branch into the Thread's branch, solve the conflicts so that both changes keep their meaning, run the project's checks and push.

## When the work is larger than its plan

Do not force it through. Build the part that can be merged alone, start a Thread for the rest with `start_thread`, and name it in the Outcome. When nothing can be merged alone, `ask`.
