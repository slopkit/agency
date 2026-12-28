# Research: task dependencies in current agent workflows

Read on 2026-12-28 for the steward review of pipeline `23987`. The question was how current agent
workflows model tasks that depend on earlier tasks, and whether they keep the dependency in the
task record so a later task is not handed out before its blocker finishes.

## Claude Code agent teams

Source: [Orchestrate teams of Claude Code sessions](https://code.claude.com/docs/en/agent-teams)
(`https://code.claude.com/docs/en/agent-teams.md`, page metadata last modified
2026-12-28T03:24:09.295Z, read 2026-12-28).

- "Tasks have three states: pending, in progress, and completed. A task can also depend on other
  tasks and shows as blocked in the task list until they're completed. You or the lead can assign a
  blocked task."
- "Claude Code manages task dependencies automatically: when a teammate completes a task that other
  tasks depend on, it unblocks the dependent tasks without any action from you."
- "Agent teams add coordination overhead and use significantly more tokens than a single session.
  They work best when teammates can operate independently. For sequential tasks, same-file edits,
  or work with many dependencies, a single session or subagents are more effective."
- "Two teammates editing the same file leads to overwrites. Break the work so each teammate owns a
  different set of files."
- Under troubleshooting: "Task status can lag: teammates sometimes fail to mark tasks as completed,
  which blocks dependent tasks. If a task appears stuck, check whether the work is actually done
  and update the task status manually or tell the lead to nudge the teammate."

Relevance to SlopKit: the four tasks of `!428` rewrite the same dispatch entry, so the doc's
warning about same-file edits and many dependencies applies directly. The doc puts dependencies in
the task list and unblocks dependents automatically when a blocker completes. Its failure mode
(task status lag) maps to our own task merge request: a blocker's plan or status can lag behind its
landed work, so the dependent's planner should re-read the blocker state when woken instead of
trusting a cached note.

## Anthropic: Building effective agents

Source: [Building effective agents](https://www.anthropic.com/research/building-effective-agents)
(published 2024-12-19, read 2026-12-28).

- Prompt chaining: "Prompt chaining decomposes a task into a sequence of steps, where each LLM call
  processes the output of the previous one. You can add programmatic checks (see 'gate' in the
  diagram below) on any intermediate steps to ensure that the process is still on track."
- "When to use this workflow: This workflow is ideal for situations where the task can be easily
  and cleanly decomposed into fixed subtasks. The main goal is to trade off latency for higher
  accuracy, by making each LLM call an easier task."
- Parallelization: "Parallelization is effective when the divided subtasks can be parallelized for
  speed, or when multiple perspectives or attempts are needed for higher confidence results." Under
  that heading, "Sectioning: Breaking a task into independent subtasks run in parallel."
- Under orchestrator-workers, the worker subtasks are "determined by the orchestrator based on the
  specific input".

Relevance to SlopKit: a task whose plan says an earlier task must land first is a chain step, not
an independent section. Running the chain steps in parallel asks for the conflict the epic plan
already warns about. The page also supports keeping the ordering as a checked step before the next
stage starts.

## Claude Code tools reference

Source: [Tools reference](https://code.claude.com/docs/en/tools-reference) (read 2026-12-28).

- `TaskCreate`: "Creates a new task in the task list."
- `TaskGet`: "Retrieves details for a specific task."
- `TaskList`: "Lists all tasks with their current status."
- `TaskUpdate`: "Updates task status, dependencies, details, or deletes tasks."

Relevance to SlopKit: dependency is a field on the task record, written and read through the task
tools rather than derived from prose on each run. The SlopKit task is a merge request with a plan
file, so the matching place for the field is the task plan header.

## Limits of the comparison

Claude Code's task list lives inside one session or one team's folder, while a SlopKit task is a
merge request opened by a scaffolder session and later deepened by a planner session in a different
run. Its dependency therefore has to survive between sessions in the repository's plan header, and
the "task completes" event has to come from the forge's merge request event. The behaviour is the
same in both: a blocked task is not handed out, and completing a blocker wakes the dependent's
owner.