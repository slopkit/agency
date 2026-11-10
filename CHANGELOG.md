# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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
