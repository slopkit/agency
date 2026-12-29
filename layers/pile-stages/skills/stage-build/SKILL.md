---
name: stage-build
description: The developer's Stage in Pile. Build the plan on the Thread's branch, and fix what review or testing sent back. Use when your Stage is Build.
---

# Build

1. Read the plan: the Outcome of the Stage Plan and the Artifact it names. Without one, the Thread's first message is the plan.
2. Build it on the Thread's branch in every repository the prompt names. `quality-bar` is always in force. Use `tdd` for new behaviour, `diagnosing-bugs` when something fails, `security-and-hardening` when the change touches untrusted input, auth, secrets, sessions, uploads, storage or third parties, and `impeccable` for UI, looking at the result with `agent-browser`.
3. Enter the project's dev environment and run its own checks there. Type checks and single test files often, the whole suite once at the end. `verification-before-completion` applies: claim nothing without fresh evidence.
4. Read the diff with `code-review` as if somebody else had written it, and fix the mandatory findings.
5. Commit to `write-tech-commit-message` and push. Pile runs the Checks itself. Do not wait for them in a loop: when the Stage needs them, it ends once they passed, and a failed one calls you again. `check_log` shows why.
6. `finish_stage` with `passed`. The Outcome is "As planned." or "As planned, except:" with each deviation and its reason, and then what the tests do not cover.

## When the work came back

The findings are in what is new since your last Turn. Use `receiving-code-review`. Fix every mandatory finding, or show with evidence that it is wrong. Optional ones are your choice. The Outcome answers each finding in one line: fixed, or declined and why.

## When the work is larger than its plan

Do not force it through. Build the part that can land, start a Thread for the rest with `start_thread`, and name it in the Outcome. When nothing can land alone, `ask`.
