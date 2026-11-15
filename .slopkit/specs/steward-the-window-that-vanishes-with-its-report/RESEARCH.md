# Research: a scan window that lives in the thing it reports on

Steward review, 2026-11-15. Question: when a periodic sweep stores its "where I got to" marker inside
the artifact it writes, what happens when that artifact is deleted, and what do mature systems do
instead?

## What the sources say

**Kubernetes API conventions: the system is level-based, not edge-triggered.** The conventions
document, in the section on conditions, state that conditions are observations and not state machines,
and that "the system is level-based rather than edge-triggered, and should assume an Open World."
That is a design rule for the whole API surface, not just status fields: a controller is expected to
answer from current state, so it does not matter which intermediate updates it missed.
Source: <https://github.com/kubernetes/community/blob/master/contributors/devel/sig-architecture/api-conventions.md>

**Kubernetes design principles: edge-triggered behaviour must be only an optimization.** The
architecture principles document puts the same rule as a requirement on control logic: "Functionality
must be *level-based*, meaning the system must operate correctly given the desired state and the
current/observed state, regardless of how many intermediate state updates may have been missed.
Edge-triggered behavior must be just an optimization." The same section adds "Assume an open world:
continually verify assumptions".
Source: <https://github.com/kubernetes/design-proposals-archive/blob/main/architecture/principles.md>

**The controller pattern: desired state versus current state, forever.** The Kubernetes controller
page describes a controller as a non-terminating loop that compares the desired state of a resource
with its current state and acts to close the gap. Nothing in that loop depends on remembering the last
event; the loop runs again.
Source: <https://kubernetes.io/docs/concepts/architecture/controller/>

**A resumption point belongs to the source stream, not to the consumer's output.** The same API
conventions define `resourceVersion` as the token that lets a client resume watching from a point,
returned by list operations "to ensure that no mutations are missed between a GET of a resource (or
list of resources) and a subsequent Watch, even if the current version of the resource is more recent."
The point is read from the system being watched, on every read — the consumer holds no durable cursor
of its own that could be deleted along with its own last report.
Source: <https://github.com/kubernetes/community/blob/master/contributors/devel/sig-architecture/api-conventions.md>

## What this means for the report

`scripts/report-stalled-merges.ts` keeps a recorded scan timestamp inside the description of the
tracker issue it maintains, and gates its merged-merge-request pass on that timestamp. When the tracker
closes — which happens on the first clean run — the timestamp goes with it, and the next run has no
window, so the pass is skipped rather than defaulted. That is an edge-triggered design in a place the
system already knows better: the report is a sweep over GitLab's current state, and GitLab's own
merge-request list endpoint is the thing that can already answer "what changed since T".

Two consequences follow directly from the principles above:

1. The window must be derivable on every run from inputs the run always has (now, and a bounded
   default span), with the marker as a refinement rather than a precondition. A missing marker must
   widen the read, never shorten it to nothing.
2. Whatever the run could not read has to be reported as unread. An empty result and an unperformed
   read are different facts, and only one of them is a clean bill of health.

The second point is also why the successor check belongs here rather than in the split machinery: the
repository's plan frontmatter (`spec:`, `source_mr_iid:`, `split_from_mr_iid:`) is current state that
a sweep can read at any time, so "did the next level get created" is a level-based question with a
level-based answer.

## Not researched

Whether the split dispatch itself should be a durable workflow (retried, persisted intents). That is
`!70`'s subject, and it is stranded; this note only argues about where the *reporting* of a lost split
should read from.
