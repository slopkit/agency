---
name: quality-bar
description: The code quality bar a change is held to before it goes for review. Use when writing, fixing, or reviewing implementation code. A demanding senior engineer should be able to approve it without a comment.
---

# Quality bar

A demanding senior engineer should be able to approve the change without a
comment. Infer the details from the cited works; where they disagree, Ousterhout
wins over *Clean Code*.

**Legibility.** Beck's Composed Method and Intention-Revealing Selector.
Fowler's Extract Function and Decompose Conditional. No wrappers that only
forward a call.

**Modules.** Parnas's information hiding. Ousterhout's deep modules, design it
twice, and define errors out of existence.

**Types.** Make illegal states unrepresentable (Minsky). Parse, don't validate
(King).

**Architecture.** Ports and Adapters. Clean Architecture's Dependency Rule.
DDD's ubiquitous language.

**Change.** Make the change easy, then make the easy change (Beck). Keep
structure and behavior changes in separate commits (*Tidy First?*).

**Scout rule.** Fix broken windows only in code you are already changing.
Propose larger refactors instead of doing them.

**Tests.** Behavior, not implementation (Khorikov). Use characterization tests
before touching legacy code (Feathers).

**Before handing in,** rewrite the weakest part of your first draft.
