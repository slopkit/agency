---
title: A stall the night names is driven once, with the reason the merge is refused
kind: spec
mr_iid: 269
---
# A stall the night names is driven once, with the reason the merge is refused

Steward review, 2026-11-30 (pipeline `18993`, scheduled 02:03:17Z, sha `a1fe4cce`).

## Problem Statement

`slopkit/agency!246` is a documentation MR: `kit::docs` at `status::approved`, no `kit::preview`. By
the fleet's own rule that is the documenter's merge lane. It has been open since 2026-11-22, and the
nightly `stalled-merges` job has named it on every one of the seven nights since:

```text
stalled !246 status::approved pipeline 176h
1 approved merge request(s) with no merge step
```

That line lives in issue #6 and is rewritten each night — 152 h on 2026-11-29, 176 h tonight. So the
fleet has a reader of stranded approvals, has known about this one for a week, and has driven
nothing. Tonight's trace says so in one line:

```text
redrive: driven=0 skipped=0 escalated=0 deferred=0 refused=0 already=0
```

Those zeros are not a quiet night. The re-drive decision is fed the unstarted-lane findings alone
([`stall-redrive.ts`](../../../src/integration/stall-redrive.ts) documents a key as "one waiting
period" and the caller passes the lane list), so an approval never becomes a key and no attempt is
ever recorded for one. Issue #6's ledger marker reads `<!-- attempts: -->` after seven nights.

The second half is that the line names one blocker while the MR has two. Tonight's single-MR read:

| field | value |
|---|---|
| `labels` | `kit::docs`, `status::approved` |
| `detailed_merge_status` | `conflict` |
| `has_conflicts` | `true` |
| `head_pipeline.status` | `failed` (pipeline `18429`, 2026-11-23 21:46) |

The printed reason is `pipeline`. The conflict flag on a listing is the unreliable one — GitLab
documents `conflicts` as returning false unless the merge status has been recomputed — but
`detailed_merge_status` was reporting `conflict` in the same read, and a failed pipeline outranked
it. So a reader who acts on "pipeline 176h" repairs CI and still cannot merge, because a conflict is
the other refusal the merge endpoint reports.

What one wake does when it does arrive is already on this MR's record. On 2026-11-23 21:27 a person
wrote `@kit-documenter resolve conflicts`; six minutes later the documenter had merged `main` in,
pushed `902ce4c8`, and reported the pipeline for it as failed. Nobody has written since. The work is
one wake away, and the night that names it has no way to send one.

The wake the relay would send also starts from the wrong premise. The re-drive prompt was written for
a lane nobody had been asked to work on: it says the status has been set and that "no note from
`@kit-<role>` has appeared since". For `!246` that is false — the documenter's own note is on the
merge request, because this is a role that wrote, pushed and stopped. The sentence is true of an
unasked lane and false of the stall this spec is about, so a drive built on it would repeat the
defect the printed line has: naming a fact that is not the one that stopped the merge.

## Solution

The nightly re-drive treats the two questions the report already asks the same way: an approved MR
whose merge step is stuck is a waiting period, gets one wake to the role that owns the merge, and then
names itself as needing a person instead of being named again in silence. The line it prints carries
the refusal the merge endpoint would give first, and the wake says it came for a stopped merge step
and names that refusal, so the request a role receives agrees with the sentence a person reads. Two
findings that describe the same waiting period are one key, one wake and one ledger line.

## Delivery shape

- Size: medium
- Shape: single-task
- Rationale: one new class of finding through an existing pure decision, one ranking rule on a line,
  and one wake sentence that must stop claiming silence; the seams and the ledger already exist.

## User Stories

1. As the person whose merge request is stuck, I want the night to send its owner one wake when the
   merge step has stopped, so a week-long stall is not a week of silence.
2. As a reader of the stall issue, I want each line to name the refusal that blocks the merge first,
   so I fix the thing that matters rather than the thing the line happens to name.
3. As the person on call, I want a stall that has already been driven once to say it needs a person,
   so I do not have to infer that from the absence of news.
4. As the role woken for a stopped approval, I want the wake to say the merge step stopped and which
   refusal holds it, so I am not told I never wrote on work that is already on the branch.
5. As the maintainer of the nightly job, I want the role woken to be the one the labels name, so the
   relay never refuses the wake the report sends.

## Implementation Decisions

**One waiting period, two findings.** A key stays what it is today: the merge request, a role, the
status label it still carries, and the newest add of that label. For a stall, that add is the approval
clock the report already reads for the age it prints. Lane findings and stall findings enter the same
plan, the same cap, and the same ledger, so the issue's single attempts marker describes every waiting
period the night considered. The key is the waiting period, not the finding: two findings that name
the same key are one drive.

**The role is the one the labels name.** The role a stall drives is the one the relay's own label rule
picks for the labels the merge request carries — the rule the relay re-checks before it dispatches a
re-drive, and, wherever the merge gate would let anyone merge at all, the role it lets merge. A stall
whose labels name no role is named in the issue and not driven: that is a merge request a person
holds, or a kind with no owner, and guessing a role would wake someone whose wake the relay then
refuses.

**A waiting period needs a readable clock.** A stall whose approval clock the label history cannot
supply is named in the issue and not driven. Without a clock there is no key, and a key written with
an empty clock would not read back from the ledger, so the role would be woken every night and never
escalated — the failure this spec removes. The report already counts such a merge request at age 0
and says the history was unreadable; the drive is the one thing it loses.

**A conflict outranks a failed pipeline.** When either conflict signal is present — the listing's flag
or the authoritative merge status — that is the reason printed, because it is the refusal the merge
endpoint reports first and the one a pipeline repair cannot clear. The listing's flag staying false
remains the documented lag it is; the point is that a conflict the authoritative field reports is no
longer hidden behind a CI failure. The reason stays one word, so the marker the issue carries remains
greppable and the ledger's format does not move.

**The wake says why it came.** A lane wake keeps today's premise: no role wrote since the clock. A
stall wake does not claim that, because a stalled approval is usually one the role wrote on and then
stopped; it says the merge step has been stuck since the clock and names the refusal the report
printed. The relay still composes the prompt itself, from values it validates on arrival — the same
kind of check the role already gets — so a token holder cannot put words in a role's mouth.

**The existing one-per-period rule carries over unchanged.** One accepted wake per waiting period; a
skip or a refusal burns no attempt and is retried the next night; a second night on the same key is an
escalation. An escalation is a line in the issue's ledger and in the trace, never a label, never a
status change, never a merge, never a question applied on the merge request.

**The night still writes only what it owns.** The job's writes stay the tracker issue and one re-drive
request per key. It merges nothing, labels nothing, undrafts nothing, and applies no
`human::question`, so a wake it sends can be refused by every guard the relay already has.

## Testing Decisions

Behaviour is observed at the seams the re-drive already uses. The report's entry point, with a stubbed
GitLab API and a stubbed relay answer, shows one night's findings, requests and ledger together,
including a night whose only finding is a stall, the night after the approval clock moved, and a merge
request both questions find. The pure decision module keeps its unit tests for the plan and the ledger,
and the marker keeps an assertion that a night's entry reads back unchanged, so an attempt cannot be
lost between two nights. The relay's wake is tested where the prompt is composed: a lane wake and a
stall wake must not say the same thing about the role's notes, and anything outside the validated
values is refused rather than merged into the prompt.

## Out of Scope

- `!246` itself. The first night after this lands drives it; what the documenter does with that wake
  is its own lane and may still end in a person.
- The daily dispatch watch for a session that answers and does nothing (open spec `!267`), and the
  missing guardian pages for 2026-11-25 and 2026-11-27. Same shape, different surface.
- Driving a stall a second time, or on a schedule shorter than one waiting period.
- Any other change to the relay's re-drive route or its guards: it keeps one wake per request, the
  same token gate, the same live-state re-checks, and the same refusal to accept text for the prompt.
- Merge requests a person holds with `human::question`, and drafts: neither is a stall.

## Further Notes

- Rejected: reusing the lane prompt unchanged for a stall. Its silence sentence is true only where no
  role wrote; sending it for an approval the role already wrote on would print a second wrong fact in
  the same night.
- Rejected: driving every stall every night. The ledger exists because a repeated wake is noise on
  the merge request and cost on the runtime; the escalation line is the answer to "still stuck".
- Rejected: a second reason field in the marker. Two reasons in one token breaks the ledger's
  comma-separated format for a fact the issue's prose can carry on the same line.
- This is the shape the project's own monitoring rule asks for: a signal that names a condition
  someone must act on. Google's SRE book asks of an alert whether it detects something "urgent,
  actionable, and actively or imminently user-visible"; a week of the same line in the same issue is
  a signal with no action attached, which is why it has to be driven or escalated to a person.
- The escalation policy is not invented here: one bounded retry and then a human is the pattern
  Temporal documents for activities that fail ("After 3 total attempts … the Workflow catches the
  error and handles it — logging, compensating, or escalating"), with the correction, not a retry,
  being what a person supplies.
