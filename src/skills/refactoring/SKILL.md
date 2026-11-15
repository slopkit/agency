---
name: refactoring
description: Find and perform structural code improvements — behavior-preserving moves, declared micro-deltas, new abstractions, and adopting a maintained dependency. Use when surveying a codebase for quality problems, removing duplication or dead code, fixing a bad abstraction, extracting a module or package, or planning a larger refactor.
---

# Refactoring

Refactoring changes structure without changing what a caller or a user can
observe. A changed return value, a new option, a renamed public symbol, or a
module other packages import from a new path are not refactors.

The janitor's lane is wider than a strict refactor. It may take three classes of
change, and only these three:

| Class | What moves | Where it ships |
| --- | --- | --- |
| **Structure** | Nothing observable: naming, extraction, dead code, module layout, composed steps | The refactor lane |
| **Declared micro-delta** | An output nothing depends on: HTML nesting that renders the same, log/console/error wording, diagnostic text, an internal file or module name | The refactor lane, with every delta named in the MR |
| **Contract** | A public API, CLI flag, config key, persisted format, HTTP or GraphQL shape, user-visible rendering | Not the janitor's; report it and let the product lane carry it |

The test is the contract: run the same checks before and after, and the diff
should be explainable as one structural move at a time.

## Declared micro-deltas

A micro-delta is behavior a reader can observe, that no real caller does. It is
allowed when all five hold:

1. You name each one in the MR under **Behavior deltas**, in words a reviewer
   can check: "the warning text becomes X", "the list wraps in a `<section>`
   instead of a `<div>`", "`buildContext` is now `context.ts`".
2. No test, snapshot, type, or documented example asserts the old form. If one
   does, that is a contract change: stop and report it.
3. Nothing external parses it. Log lines a log pipeline matches, HTML a test
   queries by tag, or a filename another package imports are all contracts in
   practice.
4. The delta makes the behavior better defined, not merely different. "The
   wording now names the failing file" is a reason; "I preferred this string"
   is not.
5. It is not a bug fix. A wrong output stays wrong until the bug has its own
   change and its own test — write the finding down instead.

A micro-delta is never the point of the MR. It is what fell out of a structural
move, and it is cheap to revert on its own.

## The two lanes

**Direct.** Moves that are safe in one sitting: rename, extract a function or
variable, flatten a conditional with guard clauses, remove dead code, move a
declaration beside its use, delete a redundant comment, split a long function
into composed steps. Also direct, as **one** move: promoting an API layer into
its own module, package, or crate when the seam already exists, and adopting a
maintained dependency for a problem the code hand-rolls today. Perform it, prove
it, and open one `kit::refactor` MR.

**Planned.** Structural work whose blast radius is too large for one review, or
whose destination is a decision rather than a move: a new abstraction with no
seam yet, a public interface many callers use, a schema or persistence
migration, a dependency swap that changes a user-visible result, or moving code
across repositories. Do not start it. Write a `kit::spec` that names the
problem, the target shape, the migration order, the risks, and the proof. The
normal spec → epic → task lane plans and executes it.

The line is the seam, not the line count. If the boundary the new module would
have already exists — a file's exports, one crate's public surface, one layer's
calls into another — then extracting it is mechanical and direct, however many
imports it rewrites. If you must first decide where the boundary goes, that is
a design decision and it is planned. When in doubt, plan it: a wrongly started
refactor costs more than a delayed one.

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
   plus, at most, declared micro-deltas. A behavior MR may follow it, in a
   separate diff (Beck, *Tidy First?*).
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

## Adding a layer of abstraction

An abstraction earns its place by hiding a decision from its callers, not by
existing. The test is whether the callers get simpler and the interface is
smaller than what sits behind it.

Extract when one of these is true:

- **A boundary already exists and is leaking.** A file's exports are the API
  layer of its package, one crate's public surface is called by two others, or
  one HTTP client sits inside a module of unrelated business logic. Splitting
  it out changes no contract: the names and signatures stay, only the address
  changes.
- **Two call sites already share the shape.** Then extract the shape they
  share, and only that (Rule of Three).
- **The code has to be tested at a seam that does not exist yet**, and the seam
  isolates an external system (a socket, a clock, a process launch, an SDK).

Extract a **dedicated package or crate** only when the module would carry its
own dependencies, its own test command, and its own release cadence. A new
crate for code that builds with the same dependencies and ships with the same
binary adds a manifest and a workspace edge, not a boundary. When the seam is
inside one crate, a module with a documented public surface is the cheaper
form.

What must be true before an abstraction with one caller ships: the caller is a
consumer of an interface that another consumer will use, or the abstraction is
the boundary between this code and an external system. An abstraction with one
caller and no such boundary is speculative — inline it.

Migration for an extraction, in order: move the code with its tests, keep every
public name, re-export from the old location if callers outside the diff exist,
then update the imports in one pass. A diff that both moves code and changes
its shape cannot be reviewed.

## Replacing custom code with a dependency

Use a dependency when it removes a whole problem, not a few lines. A hand-rolled
client for a protocol with a published specification is the usual candidate; a
60-line date formatter is not.

Before adopting one, check all of these and record the answer in the MR:

- **Maintenance.** A release, a tag, or a commit from the last twelve months,
  an issue tracker someone answers, and more than one maintainer or an
  organisation behind it. An official SDK for the protocol or service wins over
  a community wrapper; a first-party library wins over a fork of one.
- **Contract.** It covers the behavior the hand-written code covers, including
  the edge cases you can name. If it does not, the difference is a declared
  delta or a reason to stop.
- **Size and shape.** A transitive dependency tree you read (lockfile diff), a
  license compatible with the project, and no native build step the project
  cannot satisfy in its own dev shell.
- **Pinning.** The lockfile change is in the same MR, and the version is
  pinned. Never add a floating range to fix a build.
- **Exit.** You know what removing it would cost. A dependency that hides a
  protocol behind a small adapter can be removed; one whose types are threaded
  through every module cannot.

Then prove it: the existing tests still pass, the declared deltas are listed,
and the hand-written code it replaced is deleted in the same MR. A dependency
added beside the old code is not a refactor, it is a second implementation.

Install with lifecycle scripts off (`npm install --ignore-scripts`). `postinstall`
and build scripts from a package you have not read would otherwise run in a
session that holds the role's `GITLAB_TOKEN`; resolving the tree and the lockfile
is the part you need here, and the project's CI runs the rest under its own
controls.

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

- The project's own test, type-check, and lint commands, run before and after,
  in the project's own dev shell (`devenv shell -- <command>` when the project
  has a `devenv.nix` or flake). A command you could not run is named as not run.
- A diff that contains structure only, plus at most the declared micro-deltas:
  no feature, no bug fix.
- For an extraction: the seam named, the public names unchanged, the imports
  moved in one pass, and a reader able to verify that no contract changed.
- For a dependency: the maintenance evidence, the lockfile diff, and the
  hand-written code deleted.
- For a planned refactor: the characterization tests or seams that make the
  change safe, named in the plan.
- What was deliberately left alone, and why.
