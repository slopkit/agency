# Relay console — UX design and component list

Prototypes: `index.html`, `inbox.html`, `spec.html`, `task.html`. Static HTML, mock data, real
slugs from `slopkit/agency`.

## The objects

Five nouns. Everything on screen is one of them, and each has exactly one source of truth.

| Object | What it is | Where truth lives |
|---|---|---|
| **Project** | An enrolled GitLab project. | GitLab |
| **Spec run** | One spec and everything it produced: the spec MR, its epics, its tasks, their sessions. Keyed by project + spec slug, not by MR, because the spec MR merges before the tree exists. | `SPEC.md` + plan frontmatter + MR labels |
| **Task / MR** | A `kit::task`, `kit::epic`, or `kit::docs` merge request. The unit of work and the unit of conversation. | GitLab labels and notes |
| **Session** | One agent process for one (project, MR, role). | Rig runtime + Flue durable stream |
| **Round** | One review→change cycle on a task, counted from label events. Capped at 5. | GitLab label events |

## Screens

### 1. Inbox — "what needs me"

Home. Three bands, in this order:

1. **Needs you** — the cases someone has to look at: `blocked` (a person's stop; no agent can
   enter or leave it), an agent that asked a question with `human::question`, a wake that produced no
   text, and an MR left at `deploy-approved` with no session running to merge it.
2. **In flight** — a live session is working. Row shows which tool it last touched, so you can tell
   working from looping.
3. **Quiet** — drafts and idle MRs. Collapsed, low contrast, no action.

Each card answers three questions before you tap: *which spec*, *why me*, *what happens if I do
nothing*.

### 2. Spec run — the single surface

One spec, four epics, nine tasks, one screen.

- **Header** — real spec title, slug, source MR, epic and task counts.
- **Summary strip** — in flight, merged of total, needs you, blocked.
- **Progress rail** — one segment per task: merged, active, blocked, untouched. The whole execution
  in one line.
- **Three views over the same data**:
  - **Run sheet** (default) — epics as collapsible groups, tasks as rows. Each row carries phase
    chip, MR id, round pips, the owning agent with what it did last, and an explicit next action.
  - **Lanes** — Plan / Build / Review / Ship / Merged. For a wide screen and a fleet-level read.
  - **Activity** — one chronological feed across the spec's MRs.
- **Aside** — needs-your-call block, live sessions, links to `SPEC.md` and the plan tree.

### 3. Task / MR — the unit of work

- Meta line: phase chip, round pips, MR id, branch, diff size.
- **Blocked banner** when at the cap: names the count, says only a human can move it, offers the
  exits (`changes-requested`, `in-progress`, re-plan).
- **Conversation** — notes with author, role, and machine-originated status changes rendered as
  quiet system lines rather than as somebody's question.
- **Diff** — file list with change bars, unified hunks, line-anchored comments.
- **Activity** — round ledger (5 slots, which round is now), a timeline of what each side argued,
  a preview of the last agent turn, and the three session actions: open in Rig, stop, restart with
  a new instruction.

### 4. Sessions — thin

A list of live sessions with name, MR, role, age, and the same three actions. It exists because
"is anything stuck" is not always addressable through an MR.

## Core flows

**Triage sweep (phone, under a minute).** Open the inbox. Read four cards. Reply to the question,
unblock the stuck task, stop the silent session, merge the deploy-approved MR. Nothing else.

**Unblock.** Tap the blocked card → the task page opens at the banner → pick the next status →
optionally add one sentence for the agent → the MR gets the label and the developer wakes with your
sentence in the prompt.

**Answer an agent.** Card → conversation → the question is the last note → reply inline. `@kit-*`
in the composer wakes that role; a plain reply wakes the previous agent.

**Watch a run.** Spec → progress rail → the live row → last tool call. No transcript reading unless
something looks wrong, then one tap to Rig.

**Start a spec.** "New spec" on the inbox → a sheet with a project and two buttons → Start opens a
new window with the operator session. The console never hosts the grill; it starts it and gets out
of the way.

## Component list

### Shell

| Component | Notes |
|---|---|
| `AppRail` | Desktop only. Brand, four destinations, project list with live dots, identity. |
| `ProjectList` | Per-project live count. Selecting filters the inbox. |
| `TopBar` | Sticky, blurred. Crumbs left, page actions right. |
| `MobileTabBar` | Four destinations, badge on Inbox, safe-area padding. |
| `PageHeader` | Eyebrow chip, title, meta line. Titles wrap at 26ch. |

### State display

| Component | States |
|---|---|
| `PhaseChip` | plan, build, review, ship, done, blocked, attention. Always a text label, color secondary. |
| `KindChip` | spec / epic / task / docs. Monospace, uppercase, quiet. |
| `RoundPips` | 0–5 filled. `hot` at 4, `full` at 5 (red). Optional `n/5` label. |
| `LivePulse` | 2.4s ring, honors reduced motion. Never used for "last seen". |
| `ProgressRail` | One segment per task: merged / active / blocked / untouched. |
| `StatTile` | Number, label, optional tone. |
| `NextAction` | The concrete thing to do, or `no action`. Text, not a badge. |

### Inbox

| Component | States |
|---|---|
| `TriageCard` | tone: blocked / attention / neutral. Kicker, title, why-line, footer facts, 1–2 actions. |
| `WhyLine` | One paragraph. The agent's actual question goes in `<q>`. |
| `InFlightRow` | Live pulse, role, last tool call, elapsed. |
| `QuietRow` | Desaturated, single action, no urgency affordance. |
| `AsidePanel` | Label, rows, optional link-out. |

### Spec run

| Component | States |
|---|---|
| `RunSheet` | default view |
| `EpicGroup` | open / closed; header carries phase and aggregate rounds |
| `TaskRow` | default, hover, live, attention, blocked; primary action on the right |
| `LaneBoard` | five columns, horizontal scroll under 1020px |
| `LaneCard` | title + one fact |
| `ActivityFeed` | chronological, per-MR tags, your own events marked |

### Conversation

| Component | States |
|---|---|
| `Thread` | — |
| `Note` | agent, human, bot |
| `NoteHeader` | author, role, identity chip, timestamp |
| `SystemNote` | status transitions; quiet, inline, never a bubble |
| `ReplyComposer` | empty, focused, sending, failed (retry), too long |
| `MentionHint` | describes what `@kit-*` will wake, above the send button |
| `InlineReply` | per-note disclosure |

### Diff

| Component | States |
|---|---|
| `FileList` / `FileRow` | path, adds, deletes, change bar, reviewed |
| `DiffView` / `DiffHunk` / `DiffLine` | add, delete, context, hover, commented |
| `LineComment` | affordance on hover or focus, opens composer anchored to path:line |

### Activity

| Component | States |
|---|---|
| `RoundLedger` | n of 5, spent, exhausted |
| `RoundTrack` | five slots: done, current, remaining |
| `RoundTimeline` | per-round summary of both sides |
| `AgentPreview` | last turn excerpt, tool count, duration, live cursor |
| `SessionActions` | open in Rig, stop (confirm), restart with instruction |

### Input and action

| Component | Notes |
|---|---|
| `StatusMenu` | Only legal transitions, plus the two human escapes: leave `blocked`, force any status. Human-forced changes are labeled as such in the note. |
| `StartSpecSheet` | Project select and two buttons. One sentence says what happens; nothing else — no template name, no derived ids. Mobile: bottom sheet. |
| `ConfirmSheet` | Mobile-first confirm. Names the consequence, not "are you sure". |
| `Toast` | Success and failure with retry. Never auto-dismiss a failure. |

### Feedback

| Component | States |
|---|---|
| `EmptyState` | Teaches the screen, names the next action. |
| `SkeletonRow` | Loading; never a spinner in content. |
| `StaleBanner` | SSE dropped; shows last good timestamp and a retry. |
| `ErrorBanner` | GitLab 4xx/5xx with the message verbatim. |

## Rules

- One primary action per row. Everything else is text or quiet.
- Status is never color alone. Chip text carries the meaning.
- No hover-only affordances. Every action is reachable by tap and by keyboard.
- 44px minimum touch target; 8px minimum gap between destructive and safe actions.
- The composer is sticky above the tab bar, respects `safe-area-inset-bottom`, and does not cover
  the last note.
- Optimistic send, with a visible retry when it fails. A failed comment is never silently dropped.
- Machine wakes read as system lines. The transcript lane and the activity lane are separate.
- Confirmations name the consequence: "Stop the developer session — the branch stays, the
  conversation stops here."

## Data the UI needs

- Per MR: labels, notes (with author and system flag), approvals, diff, pipeline status, commits,
  label events (for rounds).
- Per spec: `SPEC.md`, `.slopkit/plans/**` frontmatter (`kind`, `parent`, `spec`, `source_mr_iid`),
  and the plan file's own MR id.
- Per session: name, status, role, project, MR, last activity.
- Per round: the label events that start one.

## Build order

1. Shell, inbox read, task conversation read, reply.
2. Spec run sheet over the real tree once the plan→MR edge exists.
3. Status actions, including the two human escapes.
4. Live session status and the activity preview.
5. Diff read with line comments.
6. Lanes and cross-spec activity.

## Deliberately absent

Chat inside the console. A grill runs in its own window, started by `StartSpecSheet`, so the
console never owns a conversation transcript.

Spec authoring, plan editing, file browsing, blame, search across code, merge conflict resolution,
image diffs, and inline thread resolution. GitLab covers each of these; the console links out.
