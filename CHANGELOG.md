# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- `mr_ask_human` lets an agent ask a person: it applies `human::question` and
  posts the question on the MR. Your reply, or removing the label, clears it and
  wakes the agent, and the console inbox lists an open question as needing you.

### Changed

- Agents merge their own work. `mr_merge` needs `status::deploy-approved`, a
  green pipeline (or none), and no conflicts, with no human approval in the
  gate. Each role merges only its own lane: documenter `kit::docs`, guardian its
  protector spec, janitor `kit::refactor`, developer the rest.
- `status::blocked` is a person's stop only. An agent that runs out of
  review/test rounds asks with `mr_ask_human` and stops, and a human answer
  opens a fresh round window.
- A merge is refused while a question is open, so an unanswered question cannot
  be merged over.

### Removed

- The `human::approved` gate is gone, and with it the relay's approval mirror,
  the `mr_revoke_approval` tool, and the console's Approve action and
  `/api/task/approve` route. A `human::approved` label left on an open MR no
  longer gates anything.

### Fixed

- A group or project access token writing to an issue no longer starts a full
  default-branch pipeline, so nightly bookkeeping stops turning `main` red
  beside the maintenance schedule.
- The relay no longer posts a silent-wake note while the agent is still working:
  activity counts tool calls as well as assistant text, and the session status
  is read before a wake is called silent.
- A wake that is genuinely silent is re-sent once instead of being reported
  after a single attempt, and the note names both attempts.

[Unreleased]: https://gitlab.techtailors.net/slopkit/agency/-/commits/main
