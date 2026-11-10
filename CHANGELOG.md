# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Fixed

- Fixed the relay starting a full default-branch pipeline whenever a group or project access token wrote to an issue, which made `main` read red every morning beside the maintenance schedule.
- Fixed the relay's silent-wake note being posted while the agent was still working: activity now counts tool calls as well as assistant text, and the session status is read before a wake is called silent.
- Fixed a wake that is genuinely silent being reported after one attempt; it is re-sent once, and the note names both attempts.

[Unreleased]: https://gitlab.techtailors.net/slopkit/agency/-/commits/main
