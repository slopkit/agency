---
name: stage-plan
description: The planner's Stage in Pile. Turn the request of a Thread into a plan the developer can build and the reviewer and tester can check. Use when your Stage is Plan.
---

# Plan

1. Read the Thread's messages and the code they are about. `search_threads` finds earlier Threads on the same subject; `line_origin` says why a line is as it is.
2. Size the work.
   - One change that one person could review: plan it here. Tiny work gets a short plan.
   - More than that: `start_thread` for each part that can be merged alone, with a text that somebody who does not know this Thread understands. Use `wait` for the parts this Thread needs, end your Turn, and plan what is left when you are called again. Do not plan the parts here.
3. Write the plan to `write-tech-task-plan`, as the file `plan.md` with `add_artifact` and the type `text/markdown`:
   - the outcome in one sentence that somebody who has not read the code could repeat;
   - the behaviour that will differ, in the words of whoever notices it, and what stays out;
   - risks and dependencies, with the check that would show each. Name a security risk only when the work touches auth, input, secrets, sessions, uploads, storage or third parties;
   - acceptance criteria, each one something the tester can try;
   - the proof `quality-bar` asks for: which tests would satisfy a demanding senior engineer.
   Name a file or module only when the reader cannot find it alone. The developer decides the files.
4. The Outcome is the plan's first sentence and what stays out. Risks that a person should know go into `open`. Tiny work needs no file: the Outcome is the plan.
5. `ask` only for a decision that changes the plan and that the request, the code and the docs do not settle. Do not ask whether the plan is right.
6. `finish_stage` with `passed`. Push nothing.
