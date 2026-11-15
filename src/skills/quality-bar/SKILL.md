---
name: quality-bar
description: The code quality bar a change is held to before it goes for review. Use when writing, fixing, or reviewing implementation code. A demanding senior engineer should be able to approve it without a comment.
---

# Quality bar

A demanding senior engineer should be able to approve the change without a
comment. Where the cited works disagree, Ousterhout wins over *Clean Code*.

**Legibility.** Write code whose intent survives the reader not having the
context you have: name things for what they mean, extract a function when you
need a comment to explain a block, and flatten conditionals that nest. Beck's
Composed Method, Fowler's Extract Function and Decompose Conditional. No
wrappers that only forward a call.

**Modules.** Hide decisions, not data: a module's interface should be far
smaller than the complexity behind it, and callers should never need to know
its internals. Parnas's information hiding; Ousterhout's deep modules, design
it twice, and define errors out of existence. If you cannot state what a module
hides, it is not one.

**Types.** Make illegal states unrepresentable (Minsky); parse at the boundary,
don't re-validate inside (King). A narrow type that travels is worth more than
a checked predicate repeated at each call site.

**Architecture.** Ports and Adapters: the domain does not import the adapter.
Clean Architecture's Dependency Rule: dependencies point inward only. DDD's
ubiquitous language — see `domain-modeling` for the glossary and ADR, which
own that; do not keep a second vocabulary here.

**Change.** Make the change easy, then make the easy change (Beck). Keep
structure and behavior in separate commits (*Tidy First?*), so each diff can
be read on its own terms.

**Scout rule.** Fix broken windows only in code you are already changing.
Propose larger refactors instead of doing them — an unrelated cleanup in this
MR is a review comment waiting to happen. That holds for every role but the
janitor, whose lane is exactly one such move when a seam already exists; see
the `refactoring` skill for when that is.

**Tests.** Behavior, not implementation (Khorikov): assert what the code
promises, not how it does it. `tdd` owns how tests are written; this bar only
says a change carries the tests that would catch its own regression, and that
legacy code gets characterization tests before you touch it (Feathers).

**Before handing in,** rewrite the weakest part of your first draft. Then read
the diff as the reviewer will: if they can approve it without a comment, it
passes.
