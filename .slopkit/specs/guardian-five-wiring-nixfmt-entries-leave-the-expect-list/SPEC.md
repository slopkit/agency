---
title: Five wiring-focused Nix formatting entries leave the expect list
kind: spec
mr_iid: 382
---
# Five wiring-focused Nix formatting entries leave the expect list

Guardian review, 2026-12-23, on main `a2ec379`. The protector layout is current
(`.protector/stack.nix`, `.protector/expect.nix`, and the generated flake and
lock in place, with no legacy root files and every stack pin matching the
generated flake and lock), so today's work is the backlog.

The 2026-12-21 review (!370, fixed in a later task) removed the five largest
entries. `.protector/expect.nix` now holds 16 entries, all `nixfmt/nixfmt`. All
are minor: nixfmt rewrites layout and preserves the syntax tree, so no entry
hides a behavior fault. This spec takes the five whose files carry wiring a
reviewer reads most closely (sandbox rules, shared role composition, pinned
skill hashes, the dev shell's credential-bearing download, and the tester's
layer wiring) and leaves the other 11 for a later review.

## Problem Statement

Every Nix edit in a drifted file mixes two layouts in one diff, and the 16
remaining entries are small but sit in files where the surrounding lines
matter:

- The devenv layer declares the session sandbox's allowed network hosts and
  writable paths; a layout reflow over that list makes a host change harder to
  spot.
- The shared role module composes every agent's base layers and sets the mem
  service's author identity; every role change reads it.
- The fetched-skills layer pins GitHub revisions and SRI hashes and vendors the
  security checklist reference; these strings must stay byte-identical and are
  edited on every skill bump.
- The root devenv shell defines the fallback `rig` download that sends
  `GITLAB_TOKEN` as a `PRIVATE-TOKEN` header, and the environment every session
  starts in.
- The tester role flake is the largest remaining role flake, with the comment
  that pins the kit node layer to avoid a `bin/node` conflict.

Because these entries are suppressed, a formatting check stays blocked from
going green on this tree; each day of edits grows the drift.

## Solution

Those five files are reformatted with the nixfmt the protector stack pins, and
their five `.protector/expect.nix` entries are deleted. No new suppression
replaces an old one, and the other 11 entries stay exactly as they are.
Reformatting preserves each file's meaning, so agents, layers, checks, and the
dev shell behave as they do today.

## User Stories

1. As a reviewer of a change to the sandbox allow list, I want that layer in
   one canonical style, so the diff shows only the hosts and paths someone
   changed.
2. As a maintainer changing how roles compose layers or how the mem service
   names its author, I want the shared role module free of layout noise, so I
   can check the wiring lines directly.
3. As a maintainer bumping a pinned skill, I want its layer in one canonical
   style, so a diff of hashes and revisions shows no reformatting beside them.
4. As the next guardian, I want each review to clear the remaining formatting
   entries, so the backlog reaches zero without one giant reformat merge.

## Implementation Decisions

All five entries share the policy `nixfmt/nixfmt`. Their guessed consequence is
minor: review noise and a blocked format check, not a behavior fault. Ranked by
how closely a reviewer reads the wiring in each file:

### 1. `nixfmt/nixfmt`, subject [layers/devenv/default.nix](../../../layers/devenv/default.nix), digest `d6392327d74484d7fee0f882470d13bbf73be2e13be545b34394a75ca9d91392`

- **Consequence:** highest of the remaining entries for review safety. The file
  holds the session sandbox's network allow list, writable paths, and
  lifecycle keep paths, so reviewers read its structure closely; drift there
  sits on the rules that bound what a session can reach.
- **Refactor:** run nixfmt over [layers/devenv/default.nix](../../../layers/devenv/default.nix)
  and accept its layout. Every host, path, package, and attribute value stays
  as it is.
- **Acceptance:** the `nixfmt/nixfmt` finding for that file is no longer
  reported by `protector check`, its expect entry is deleted, no unexpected
  violation replaces it, and the layer evaluates to the same module.

### 2. `nixfmt/nixfmt`, subject [agents/role.nix](../../../agents/role.nix), digest `23a858a1e62d2edda1af6672df0ad6632d5121b7a7e492022750a3bfe083ec9c`

- **Consequence:** minor to medium for review safety. Every role module
  imports this shared module; its compose list, Flue agent module path, and
  mem service environment are read on each agent change.
- **Refactor:** run nixfmt over [agents/role.nix](../../../agents/role.nix) and
  accept its layout, keeping the comments and every attribute value as they
  are.
- **Acceptance:** the `nixfmt/nixfmt` finding for that file is no longer
  reported, its expect entry is deleted, and every role module still produces
  the same agent configuration.

### 3. `nixfmt/nixfmt`, subject [layers/fetched-skills/default.nix](../../../layers/fetched-skills/default.nix), digest `7670228afd341ec10bcd5ade36faf9a561be00585c896cab24dbfe1cbeb9b79e`

- **Consequence:** minor to medium. The file pins GitHub revisions and SRI
  hashes for every fetched skill and vendors the security checklist reference;
  reformatting beside those strings adds risk to a diff that must keep them
  exact.
- **Refactor:** run nixfmt over [layers/fetched-skills/default.nix](../../../layers/fetched-skills/default.nix)
  and accept its layout. Every revision, hash, repo, skill path, and file
  mapping keeps its exact value.
- **Acceptance:** the `nixfmt/nixfmt` finding for that file is no longer
  reported, its expect entry is deleted, and the layer keeps the same skills,
  hashes, and vendored files.

### 4. `nixfmt/nixfmt`, subject [devenv.nix](../../../devenv.nix), digest `847af81eb502dbeac504b80a46462bf5409c2cd3a77b2e0ae3b716d920b64a94`

- **Consequence:** minor. The root dev shell defines the fallback `rig`
  download that carries `GITLAB_TOKEN` in a request header, the default model
  and Postgres host environment, and the shell banner.
- **Refactor:** run nixfmt over [devenv.nix](../../../devenv.nix) and accept its
  layout. The embedded shell script text, package list, and environment values
  stay byte-identical.
- **Acceptance:** the `nixfmt/nixfmt` finding for that file is no longer
  reported, its expect entry is deleted, and `devenv shell` exposes the same
  packages, scripts, and environment.

### 5. `nixfmt/nixfmt`, subject [agents/agency-tester/flake.nix](../../../agents/agency-tester/flake.nix), digest `db4fa4bba839dd6eb60d8ad5c26270a78236ca01f64a1fec3b87da17c1f7e5cf`

- **Consequence:** minor. It is the largest remaining role flake, wiring the
  hunt and browser layers and the comment that pins the kit node layer to
  avoid a `bin/node` conflict.
- **Refactor:** run nixfmt over [agents/agency-tester/flake.nix](../../../agents/agency-tester/flake.nix)
  and accept its layout. Inputs, layer modules, the node override, and the
  comment stay as they are.
- **Acceptance:** the `nixfmt/nixfmt` finding for that file is no longer
  reported, its expect entry is deleted, and the tester flake evaluates to the
  same outputs.

## Testing Decisions

No new automated tests: a pure reformat has no behavior to assert. The proof is
the project's `protector:check` job on the MR pipeline, plus the Nix checks
that materialize the agents, layers, and dev shell to show evaluation is
unchanged. Where the CI result does not settle it, run the protector wrapper
from `devenv shell` and confirm the five findings are gone, the five expect
entries are deleted, the file still holds 11 entries, and no unexpected
violation appears. Testers should check for regressions on a running MR
pipeline and confirm the diff touches only layout in the five files.

## Out of Scope

- The remaining 11 `nixfmt/nixfmt` expect entries: the developer, documenter,
  indexer, janitor, planner, reviewer, scaffolder, and steward role flakes,
  the documenter and scaffolder role default modules, and the protector layer
  module.
- Adding a formatting CI gate or a pre-commit format hook.
- Any change to `.protector/stack.nix` pins or the generated
  `.protector/flake.nix` and `.protector/flake.lock` inputs.
- Any edit to the five files beyond what nixfmt produces.
- Adding, relaxing, or re-silencing any expect entry.

## Further Notes

All 16 entries share one policy and one consequence class, so this ranking is a
priority order, not a claim that any entry hides a bug. The local protector
binary in this session is 0.1.0 and cannot parse the `dependsOn` field in
`.protector/stack.nix`; the generated flake and lock already match every pin
in the stack, so no layout migration or sync regeneration is part of this
spec.
