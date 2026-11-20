---
name: review-documentation
description: Judge documentation in a change — what it may say, what the code already says, and whether the change needs a doc line at all. Use when reviewing a diff that touches docs or a changelog, and as the criteria to write against.
---

# Reviewing documentation

Documentation is worth its maintenance cost only when it answers a question
the source cannot. Read every added line against that test.

**The code is the source of truth for what it does.** A page that repeats it is
a second copy that goes wrong silently. Reject, as documentation:

- tables of public items, exports, options, or flags;
- environment and cache precedence chains;
- call graphs and "who calls what";
- file, function, or line counts;
- test names, coverage claims, and pasted command output.

If a tool can generate it from the source, the answer is to generate it, not to
write it by hand.

**Architecture is the exception.** Components, their responsibilities, the data
flow between them, and the constraints that explain the shape cannot be read out
of the source in one pass. That page must exist and must be current; a false
architecture claim is a mandatory finding.

**Most changes need no documentation.** A doc change is justified when:

- a page in the repository now states something false, or
- user-visible behaviour changed and the repository keeps a changelog.

Missing documentation that nobody would look for is not a finding. Do not ask
for a page because a symbol is new.

**The changelog speaks to the person using the software.** User-visible
behaviour only, in the file's own voice and structure, under the group it uses
for unreleased work. No invented version or date, no commit hashes, no file
paths, no internal refactors, no test or CI notes.

**Prefer removal to addition.** The shortest form that answers the question
wins. Cut a paragraph before rewriting it; delete a page whose subject is gone;
keep one home for one fact, and name the other page instead of repeating it.

**Judge the decision, not the wording.** Documentation of a decision belongs in
the merge request that made it, not in a page that will drift from the code.
A spec or design document is a record of what was decided, not a place to append
how the code turned out.

## Findings

Mark each finding **mandatory** or **optional**, and say which rule it breaks.
Suggest the documentation you think is missing; the documenter decides and
answers in a note. Do not rewrite its prose in a comment.
