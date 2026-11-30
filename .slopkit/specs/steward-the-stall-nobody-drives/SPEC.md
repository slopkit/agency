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

## Solution

The nightly re-drive treats the two questions the report already asks the same way: an approved MR
whose merge step is stuck is a waiting period, gets one wake to the role that owns the merge, and
then names itself as needing a person instead of being named again in silence. The line it prints
carries the refusal the merge endpoint would give first, so the wake and the sentence agree about
what is wrong.

## Delivery shape

- Size: medium
- Shape: single-task
- Rationale: one new key in an existing pure decision, one ranking rule on a line, and the tests
  that pin both.

## User Stories

1. As the person whose merge request is stuck, I want the night to send its owner one wake when the
   merge step has stopped, so a week-long stall is not a week of silence.
2. As a reader of the stall issue, I want each line to name the refusal that blocks the merge first,
   so I fix the thing that matters rather than the thing the line happens to name.
3. As the person on call, I want a stall that has already been driven once to say it needs a person,
   so I do not have to infer that from the absence of news.
4. As the maintainer of the nightly job, I want the role woken to be the one the merge gate names, so
   the report and the relay cannot disagree about who owns a merge.

## Implementation Decisions

**One waiting period, two findings.** A key stays what it is today: the merge request, a role, the
status label it still carries, and the newest add of that label. For a stall, that add is the
approval clock the report already reads for the age it prints. Lane findings and stall findings enter
the same plan, the same cap, and the same ledger, so the issue's single attempts marker describes
every waiting period the night considered.

**The role is the merge gate's, not a second table.** The role a stall drives is the one the labels
already name — the same decision the relay re-checks before it accepts a re-drive and the same one the
merge gate enforces. A stall whose labels name no role is named in the issue and not driven: that is
a merge request a person holds, or a kind with no owner, and guessing a role would wake someone whose
wake the relay then refuses.

**A conflict outranks a failed pipeline.** When either conflict signal is present, that is the reason
printed, because it is the refusal the merge endpoint reports first and the one a pipeline repair
cannot clear. The listing's flag staying false remains the documented lag it is; the point is that a
conflict reported by the authoritative field is no longer hidden behind a CI failure. The reason stays
one word, so the marker the issue carries remains greppable and the ledger's format does not move.

**The existing one-per-period rule carries over unchanged.** One accepted wake per waiting period;
a skip or a refusal burns no attempt and is retried the next night; a second night on the same key is
an escalation. An escalation is a line in the issue and in the trace, never a label, never a status
change, never a merge, never a question applied on the merge request.

**The night still writes only what it owns.** The job's writes stay the tracker issue and one
re-drive request per key. It merges nothing, labels nothing, undrafts nothing, and applies no
`human::question`, so a wake it sends can be refused by every guard the relay already has.

## Testing Decisions

Behaviour is observed at the seam the re-drive tests already take: a stubbed GitLab API and a stubbed
relay answer, driven through the report script's entry point. That seam can show a night whose only
finding is a stall, a night after the approval clock moved, a stall whose role the labels do not name,
and a merge request that is both conflicted and red — the four cases where the old behaviour and the
new one differ. The pure decision module keeps its unit tests, and the format of the issue's marker
gets an assertion of its own, so a ledger change cannot silently stop the issue from commenting.

## Out of Scope

- `!246` itself. The first night after this lands drives it; what the documenter does with that wake
  is its own lane and may still end in a person.
- The daily dispatch watch for a session that answers and does nothing (open spec `!267`), and the
  missing guardian pages for 2026-11-25 and 2026-11-27. Same shape, different surface.
- Driving a stall a second time, or on a schedule shorter than one waiting period.
- Any change to the relay's re-drive route, its guards, or its prompt.
- Merge requests a person holds with `human::question`, and drafts: neither is a stall.

## Further Notes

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
