---
name: code-review
description: Review the changes since a fixed point (commit, branch, tag, or merge-base) along two axes — Standards (does the code follow this repo's documented coding standards?) and Spec (does the code match what the originating issue/PRD asked for?). Runs both reviews in parallel sub-agents and reports them side by side. Use when the user wants to review a branch, a PR, work-in-progress changes, or asks to "review since X".
---

Two-axis review of the diff between `HEAD` and the MR target / merge-base:

- **Standards** — does the code conform to this repo's documented coding standards?
- **Spec** — does the code faithfully implement the originating `.slopkit` plan/spec?

Run both axes in this session (no parallel `Agent` / subagent tool in SlopKit CI), then report them side by side.

## Process

### 1. Pin the fixed point

Use the merge request target branch (or its merge-base with `HEAD`) unless the human named another fixed point. The MR context's `Branches` line names both: the fixed point is `origin/<target>`.

The checkout is not refreshed between wakes, so first run `git fetch origin` and `git merge --ff-only origin/<source>`: a re-run otherwise reviews the commit the last wake saw. If `origin/<target>` does not resolve or `git merge-base origin/<target> HEAD` finds nothing, the clone is shallow; run `git fetch --unshallow origin` and retry. Never review `HEAD~1` or the whole tree in place of the MR diff.

Capture the diff command once: `git diff <fixed-point>...HEAD` (three-dot, so the comparison is against the merge-base). Also note the list of commits via `git log <fixed-point>..HEAD --oneline`.

Before going further, confirm the fixed point resolves (`git rev-parse <fixed-point>`) and the diff is non-empty. A bad ref or empty diff should fail here.

### 2. Identify the spec source

Look for the originating spec, in this order:

1. Plan/spec files under `.slopkit/` for this MR (task → epic → spec chain).
2. Issue/MR references in commit messages — fetch via GitLab tools when needed.
3. A path the user passed as an argument.
4. If nothing is found, ask via `mr_comment`. If they say there isn't one, the **Spec** axis skips and reports "no spec available".

### 3. Identify the standards sources

Anything in the repo that documents how code should be written, such as `CODING_STANDARDS.md` or `CONTRIBUTING.md`.

On top of whatever the repo documents, the Standards axis always carries the **smell baseline** below — a fixed set of Fowler code smells (_Refactoring_, ch.3) that applies even when a repo documents nothing. Two rules bind it:

- **The repo overrides.** A documented repo standard always wins; where it endorses something the baseline would flag, suppress the smell.
- **Always a judgement call.** Each smell is a labelled heuristic ("possible Feature Envy"), never a hard violation — and, like any standard here, skip anything tooling already enforces.

Each smell reads *what it is* → *how to fix*; match it against the diff:

- **Mysterious Name** — a function, variable, or type whose name doesn't reveal what it does or holds. → rename it; if no honest name comes, the design's murky.
- **Duplicated Code** — the same logic shape appears in more than one hunk or file in the change. → extract the shared shape, call it from both.
- **Feature Envy** — a method that reaches into another object's data more than its own. → move the method onto the data it envies.
- **Data Clumps** — the same few fields or params keep travelling together (a type wanting to be born). → bundle them into one type, pass that.
- **Primitive Obsession** — a primitive or string standing in for a domain concept that deserves its own type. → give the concept its own small type.
- **Repeated Switches** — the same `switch`/`if`-cascade on the same type recurs across the change. → replace with polymorphism, or one map both sites share.
- **Shotgun Surgery** — one logical change forces scattered edits across many files in the diff. → gather what changes together into one module.
- **Divergent Change** — one file or module is edited for several unrelated reasons. → split so each module changes for one reason.
- **Speculative Generality** — abstraction, parameters, or hooks added for needs the spec doesn't have. → delete it; inline back until a real need shows.
- **Message Chains** — long `a.b().c().d()` navigation the caller shouldn't depend on. → hide the walk behind one method on the first object.
- **Middle Man** — a class or function that mostly just delegates onward. → cut it, call the real target direct.
- **Refused Bequest** — a subclass or implementer that ignores or overrides most of what it inherits. → drop the inheritance, use composition.

### 4. Run both axes

Perform **Standards** and **Spec** reviews yourself in this session (sequentially is fine). Keep findings separate — do not merge or rerank across axes.

**Standards** — report, per file/hunk where relevant: (a) every place the diff violates a documented standard: cite the standard (file + the rule); and (b) any baseline smell you spot: name it and quote the hunk. Distinguish hard violations from judgement calls — documented-standard breaches can be hard, but baseline smells are always judgement calls, and a documented repo standard overrides the baseline. Skip anything tooling enforces.

**Spec** — report: (a) requirements the spec asked for that are missing or partial; (b) behaviour in the diff that wasn't asked for (scope creep); (c) requirements that look implemented but where the implementation looks wrong. Quote the spec line for each finding.

If the spec is missing, skip Spec and note this in the final report.

### 5. Aggregate

Post one `mr_comment`. Its first line is the commit and the verdict: "changes requested", "approved, 2 optional findings", or "no findings". Then come the findings, mandatory and optional, under `## Standards` and `## Spec`. A heading appears only above a finding. Do **not** merge or rerank findings across axes (see _Why two axes_).

The note is the list of things the author has to act on or decide. Each finding stands alone: where it is, what goes wrong, what would resolve it. What you checked and found sound is already said by the verdict. Name a check only when you could not run it and the tester should.

```markdown
Reviewed `f85f6546`: changes requested.

## Spec

- **Mandatory** `relay/webhook.ts:184` hardcodes `https://github.com`, which `main` replaced with `GITHUB_WEB_URL`. Merging as is brings the literal back; use the constant.

## Standards

- **Optional** `relay/webhook.ts:459` works out the forge again for each request although the handler already knows it. Pass it through so the two cannot disagree.
```

With no findings the whole note is: Reviewed `f933e4d0`: no findings.

## Why two axes

A change can pass one axis and fail the other:

- Code that follows every standard but implements the wrong thing → **Standards pass, Spec fail.**
- Code that does exactly what the issue asked but breaks the project's conventions → **Spec pass, Standards fail.**

Reporting them separately stops one axis from masking the other.
