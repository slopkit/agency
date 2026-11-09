---
name: refactoring
description: Find and perform behavior-preserving code improvements. Use when surveying a codebase for quality problems, removing duplication or dead code, fixing a bad abstraction, or planning a larger refactor.
---

# Refactoring

Refactoring changes structure without changing behavior. If an input that used
to produce one output now produces another, the change is not a refactoring —
it is a feature, a bug fix, or a behavior change, and it belongs in its own
change with its own tests.

The test is the contract: run the same checks before and after, and the diff
should be explainable as one small structural move at a time.

## The two lanes

**Direct.** Small moves that are safe in one sitting: rename, extract a
function or variable, flatten a conditional with guard clauses, remove dead
code, move a declaration beside its use, delete a redundant comment, split a
long function into composed steps. Perform them, prove them, and open one
`kit::refactor` MR.

**Planned.** Structural work whose blast radius is too large for one review:
extracting a module, removing duplication across packages, replacing a custom
implementation with a maintained dependency, changing an interface many callers
use, or migrating a layer. Do not start it. Write a `kit::spec` that names the
problem, the target shape, the migration order, the risks, and the proof. The
normal spec → epic → task lane plans and executes it.

A finding that needs a design decision is planned, not direct. When in doubt,
plan it: a wrongly started refactor costs more than a delayed one.

## Safety protocol

1. **Pin the behavior.** Identify the checks that cover the area: the project's
   test command, type check, lint, and any characterization tests. Run them
   before you edit. If no test covers the code you are about to move and the
   move is not provably mechanical, write a characterization test first
   (Feathers). Assert actual behavior, not what you wish it were.
2. **One move at a time.** Make the smallest change that compiles and passes.
   Do not mix a rename with a behavior fix, a dependency swap with formatting,
   or a module extraction with a new feature.
3. **Keep structure and behavior separate.** A refactor MR contains structure
   only. A behavior MR may follow it, in a separate diff (Beck, *Tidy First?*).
4. **Re-run the checks.** The same commands, on the final diff. If a check was
   already red, say so and name what you did not verify. Do not "fix" an
   unrelated red check inside a refactor MR.
5. **Stop when the slice is done.** The camp-site rule is "leave it better",
   not "finish the whole campsite". A second, larger cleanup is a new finding
   and a new MR (Fowler, *Opportunistic Refactoring*).

## Smell sweep

Fowler's code smells (*Refactoring*, ch. 3) are the search list. Treat each as
a question about the reader's experience, not a hard violation. Skip anything
a linter, type checker, or formatter already enforces.

| Smell | What to look for | Usual move |
|---|---|---|
| Mysterious name | A name that hides what it does or holds | Rename; if no honest name comes, the design is unclear |
| Duplicated code | The same shape in two or more places | Extract the shared shape; do not abstract on the second copy |
| Long function | A function with several levels of detail | Extract Function, Compose Method, guard clauses |
| Long parameter list | Values that always travel together | Introduce Parameter Object |
| Global mutable data | State any caller can change | Encapsulate; pass explicit parameters |
| Divergent change | One module edited for unrelated reasons | Split so each module changes for one reason |
| Shotgun surgery | One logical change forces many files | Gather what changes together |
| Feature envy | A function reaches into another module's data | Move the function to the data it envies |
| Data clumps | The same few fields keep travelling together | Bundle them into a type |
| Primitive obsession | A string or number stands in for a domain concept | Give the concept a small type |
| Repeated switches | The same switch on the same type recurs | Polymorphism or one shared map |
| Speculative generality | Hooks, parameters, or layers no caller uses | Delete them; inline back until a need is real |
| Temporary field | A field used only in one path | Move it to where it is used, or extract a type |
| Message chains | Long `a.b().c().d()` navigation | Hide the walk behind one method |
| Middle man | A wrapper that only forwards | Remove it and call the target |
| Refused bequest | A subtype ignores most of what it inherits | Composition instead of inheritance |
| Comments as deodorant | A comment explaining confusing code | Make the code say it; then delete the comment |

## Duplication and abstraction

Duplication is a signal, not a command. The Rule of Three: tolerate the second
copy; extract when the third shows the same shape. A premature abstraction is
more expensive than a little duplication because it couples callers to a guess.

A good abstraction hides a decision, not data (Parnas). The interface should be
much smaller than the implementation behind it, and callers should not need to
know its internals (Ousterhout, deep modules). If you cannot say what a module
hides, it is not a module.

Signs the abstraction is wrong:

- A wrapper whose body is one forwarding call, and whose name adds nothing.
- An interface with one implementation and no second use in sight.
- A base class or generic parameter that exists for a variant nobody needs.
- A config flag with one value, or a hook no caller registers.
- A `utils` module that everything imports and nothing owns.
- Parallel hierarchies that must change together.
- A function whose name needs the word "and".

Repair in this order: inline the indirection back, re-read the call sites, then
extract the seam the call sites actually share. Do not add another layer to
hide the bad one.

## Replacing custom code with a dependency

Use a dependency when it removes a whole problem, not a few lines. Check that it
is maintained, has a compatible license, is a reasonable size, has no
transitive surprise, and covers the behavior you need — including the edge
cases your custom code handled. If the swap changes behavior, it is not a
refactor and needs a plan. Never replace code you have not read, and never
introduce a dependency to avoid understanding the existing one.

## Legacy code

Untested code is legacy code, whatever its age. Use the legacy change loop
(Feathers): identify the change point, find a test point, break the dependency
that blocks it, write characterization tests, then change and refactor. Prefer
the smallest seam that lets you observe the behavior. Sprout a new method or
class and delegate to it when the surrounding code is too tangled to edit
safely; wrap when the new behavior is as important as the old. Remove the
temporary seam once real tests and structure exist.

Do not start with a rewrite. A rewrite is a behavior-change project with a
refactor's name.

## Prioritize

Rank by consequence and reach, not by how easy the diff is:

1. Correctness and security risks hiding behind confusing code.
2. Duplication that makes a real change ship in several places.
3. Wrong abstractions that force every caller through a bad interface.
4. Dead code, unused exports, and unreachable branches.
5. Readability: names, guard clauses, composed steps, comments.

A cleanup in code nobody will touch again is usually not worth it. A cleanup in
the path of the next change is (Beck, *Tidy First?*).

## Good practices

- **Small, reversible steps.** A refactoring is a sequence of moves too small
  to be worth mentioning, each verified by the suite (Fowler). If you cannot
  stop halfway and still ship, the step is too big.
- **Behavior first, structure second.** Never change both in one commit.
  Reviewers should be able to read each diff on its own terms (Beck).
- **The reader is the customer.** Code is read far more than it is written.
  Optimize for the next person's comprehension, not for cleverness or line
  count (Ousterhout; Kernighan and Pike).
- **Names are design.** A good name removes the need for a comment. If the
  name is hard, the responsibility is probably mixed.
- **Composed Method.** A function should read as a few intention-revealing
  steps at one level of detail (Beck; Kerievsky).
- **Deep modules.** Prefer a simple interface over a complex implementation
  to a shallow module that exposes its complexity. Design it twice and pick
  the deeper one (Ousterhout).
- **Make illegal states unrepresentable.** Parse at the boundary and let the
  type carry the invariant; do not re-validate everywhere (Minsky; King).
- **Errors are part of the interface.** Define errors out of existence where
  possible; otherwise make the failure explicit and local (Ousterhout).
- **The scout rule, bounded.** Leave the code you touched better. Propose the
  larger cleanup; do not smuggle it into an unrelated MR.
- **Measure the claim.** "Simpler" is a hypothesis. The proof is the check
  that still passes, the diff that got smaller, and a reader who can follow it.
- **Know when to stop.** Refactoring has a bad reputation because people did
  not stop. A better codebase is the goal, not a perfect one.

## Sources

- Martin Fowler, *Refactoring: Improving the Design of Existing Code*, 2nd ed.
  (2018) — the catalog and the discipline of behavior-preserving moves.
- Kent Beck, *Tidy First?* (2023) — tiny tidyings, separate structure from
  behavior, and the economics of when to tidy.
- Michael Feathers, *Working Effectively with Legacy Code* (2004) — seams,
  characterization tests, and the legacy change loop.
- John Ousterhout, *A Philosophy of Software Design*, 2nd ed. (2021) — deep
  modules, information hiding, and complexity as dependencies plus obscurity.
- Joshua Kerievsky, *Refactoring to Patterns* (2004) — when a pattern removes
  duplication and when it adds ceremony; Compose Method.
- Andrew Hunt and David Thomas, *The Pragmatic Programmer*, 2nd ed. (2019) —
  DRY as knowledge duplication, orthogonality, and reversible decisions.
- Brian W. Kernighan and Rob Pike, *The Practice of Programming* (1999) —
  clarity, simplicity, and the discipline of reading code as a reader.

## Proof for a refactor MR

- The project's own test, type-check, and lint commands, run before and after.
- A diff that contains structure only; no behavior change, no new feature.
- For a planned refactor: the characterization tests or seams that make the
  change safe, named in the plan.
- What was deliberately left alone, and why.
