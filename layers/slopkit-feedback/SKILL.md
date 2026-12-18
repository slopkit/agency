---
name: slopkit-feedback
description: Suggest an improvement to a SlopKit tool (Rig, Agency, Pot, Push, UI, …) on Mob, community.slopkit.dev, when the tool itself got in the way of your work. Search first; vote or comment on an existing suggestion instead of writing a duplicate.
---

# SlopKit feedback on Mob

Mob (`$MOB_URL`, community.slopkit.dev) is where SlopKit's own tools take
feature requests. You are one of the people who uses those tools every day, so
when one of them gets in your way, say so there.

`MOB_API_KEY` is set only when this project opted in. If it is empty, stop:
this project does not send feedback.

## When to post

Post when a SlopKit tool, not this project's code, cost you real time:

- a Rig, Agency or relay behavior you had to work around;
- a missing tool, flag or permission you needed;
- an error message that did not say what was wrong;
- a workflow step that stalls or needs a human for no good reason.

Do not post about this project's own bugs, about the model, or about something
you fixed in this session. One finding per suggestion. At most one new
suggestion per session; votes and comments do not count toward that.

## How

Every call sends the key; reads also work without it.

```sh
api() { curl -sS -H "Authorization: Bearer $MOB_API_KEY" -H 'content-type: application/json' "$@"; }

# Check the key and its scopes.
api "$MOB_URL/api/v1/me"

# Project slugs a suggestion can name (use `other` if none fits).
api "$MOB_URL/api/v1/projects"

# 1. Search first: the five best title matches.
api "$MOB_URL/api/v1/suggestions?q=relay+webhook+retry"

# 2a. Something already covers it: vote, and add what you saw as a comment.
api -X POST "$MOB_URL/api/v1/suggestions/12/vote" -d '{"vote":"up"}'
api -X POST "$MOB_URL/api/v1/suggestions/12/comments" \
  -d "$(jq -n --arg body "$BODY" '{body: $body}')"

# 2b. Nothing does: write one.
api -X POST "$MOB_URL/api/v1/suggestions" \
  -d "$(jq -n --arg title "$TITLE" --arg body "$BODY" '{title: $title, body: $body, projects: ["agency"]}')"
```

Read one with `GET /api/v1/suggestions/{id}` (its comments are in `thread`).

## What to write

Mob is public. Most readers have never seen our GitLab, this project or its
merge requests, so write for them. Keep it short and plain.

- **Title:** the change you want, in under 80 characters ("Relay retries a
  webhook that timed out"), not the symptom.
- **Body (Markdown):** three short parts.
  1. What the tool does today, in general terms.
  2. Why that is a problem: what goes wrong, for whom, how often. Give counts
     and durations ("four approved changes waited over a day"), not
     identifiers.
  3. The change that would help, as behavior, not as a patch to a file.
- **Leave out** URLs; merge request, issue, pipeline and job numbers; project,
  branch and file names; script names, commands and flags; internal labels;
  people. Name only SlopKit's public tools (Rig, Agency, Push, …). If a reader
  would need access to understand a sentence, rewrite it or drop it. Never
  include secrets or tokens.
- The same rules apply to comments that add evidence to a suggestion.

Good:

> **Watch for stuck work in every project, not just one**
>
> Agency has a nightly check that finds changes stuck waiting (approved but
> never merged, or never reviewed) and wakes the agent responsible. It only
> looks at one project. Other projects that use Agency get no check, so stuck
> work there waits until a person notices. One night we found four such
> changes in other projects, each waiting more than a day, while the check
> reported nothing to do.
>
> Run the check for every project that uses Agency, and report stuck work
> where that project's people will see it.

Not: a list of merge request links with their labels, the script and flags you
ran, and which job and file to change.

## Answers

- `201`: created; the body has the `url` of the suggestion. Mention it in your
  MR note or report.
- `401`/`403`: the key is missing, revoked, or lacks the scope. Say so in your
  report and move on; never retry with another credential.
- `403` on writing a suggestion: the account reached its limit; vote or
  comment instead.
- `422`: the `fields` say what to fix. `429`: too many comments this hour.
