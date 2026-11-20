# Devenv Agent Layer — Design

- **Date:** 2026-10-08
- **Status:** Draft (awaiting review)
- **Kind:** new standalone rig layer + runtime store lifecycle for tester and developer

## Summary

The tester (and developer) sessions cannot run project tooling. A session's
`PATH` exposes only the composed layer packages; a Rust change (e.g.
`slopkit/cram` MR !10) has no `cargo`, no `nix`, no `devenv`, no `sed`. The
tester read the diff and approved with no run, and said so in its note.

Fix it with a standalone **`layers/devenv`** layer that ships `devenv` and the
Nix configuration, while the **runtime provides `nix`** *(superseded
2026-11-15: the layer ships `nix` as well — see the amendment)*. A session then
enters the cloned project's dev environment (`devenv shell`, `devenv test`) and
installs project dependencies. The layer stands alone — no `compose`, because
the roles that use it already compose `agency` (flue + git + node). Compose it
on the tester and developer role flakes.

The store model is a **plain overlayfs** over the runtime's shared store (lower
= shared, upper = per-session) with the session's store DB seeded from the
shared store. The shared cache is the SlopKit **Attic**
(`cache.slopkit.dev/slopkit`). On session end the runtime pushes to Attic the
paths the session pulled from upstream caches (`cache.nixos.org`, Cachix), so
later sessions substitute from Attic instead of the network.

`local-overlay-store` is **not** used: it is a CppNix-only experimental feature
that neither Lix (agentix, discworld) nor nix-portable's bundled nix 2.20.6
implements. A plain overlayfs plus a seeded local-store DB works on all of them.

## Goals

- `layers/devenv` is host-agnostic and does not depend on a host `nix-daemon`
  or on `nix-portable` virtualizing `/nix` inside the session. *(The original
  wording — "it ships no `nix` (the runtime provides it)" — is superseded by
  the 2026-11-15 amendment: the layer ships `pkgs.nix`.)*
- A tester/developer session can run `devenv shell` and have the project's
  dependencies (compilers, linters, test runners) appear.
- Writes the session makes to the store persist for the life of the session
  and are removed when the session is wiped; the shared lower is never modified
  by a session.
- Substitutions come from Attic first; a miss falls through to
  `cache.nixos.org` / Cachix and is mirrored into Attic at session end.

## Non-goals

- Per-session store isolation is not a security boundary; the lower is shared
  read-only.
- Cross-session sharing of locally **built** paths. Only upstream-substituted
  paths are promoted to Attic.
- Replacing or duplicating CI (`cargo`, `bun`, protector). Agents still treat
  CI as the merge gate.
- Changing the relay, dispatch, status machine, or any GitLab tool.

## Decisions

| # | Decision |
|---|----------|
| Layer | New `layers/devenv/`, **standalone** (`compose` omitted; the rig engine always prepends `base`). Ships `pkgs.devenv` + `NIX_CONFIG` + sandbox + AGENTS.md. No `pkgs.nix` *(superseded 2026-11-15: it ships `pkgs.nix` too — see the amendment)*. |
| Consumers | `agents/agency-tester` and `agents/agency-developer` add `layers.devenv` to `agent.compose`. |
| Runtime nix | The runtime injects the `nix` it already resolves (`resolve_nix()`: host nix/Lix, or nix-portable on a non-Nix host) into the session. Version consistency across hosts is a known risk. |
| Store | Plain overlayfs: lower = runtime shared store `$RIG_DATA_DIR/store/nix/store` (read-only), upper = per-session `$RIG_DATA_DIR/sessions/<id>/nix/upper`. Logical store stays `/nix/store`. |
| Overlay mount | Created by **bubblewrap ≥ 0.11** (`--overlay-src … --overlay RWSRC WORKDIR DEST`), inside the session's user+mount namespace. Requires no host privileges. |
| DB | Per-session local-store SQLite DB at `sessions/<id>/nix/state/db`, **seeded from the shared store's `db/`**. New paths are registered by Nix. Not overlaid; not experimental. |
| Shared cache | SlopKit Attic `https://cache.slopkit.dev/slopkit` is the first substituter; `cache.nixos.org` and configured Cachix caches follow. |
| Pull caching | On session end, push to Attic only paths used in the session that carry a verified upstream signature. Verification uses the runtime's own nix and trusted keys, never the session DB. |
| Persistence | Upper/state under the session dir, so `keepPaths`/wipe and `recycleAfterMs` already govern it. |
| Upper cap | Runtime soft cap (monitor the upper's size, `nix store gc` the session store, stop the session if over). Hard caps are filesystem-specific (project quota on ext4/XFS, qgroup on btrfs) and applied opportunistically when detected; bwrap cannot cap on-disk usage. |

> **Amendment (2026-11-15).** The runtime's nix injection is optional in
> practice: `ensure_store_nix` returns `None` when the runtime host's nix is not
> a `/nix/store` path (a nix-portable launcher is not), and all 33 janitor
> sessions, and the tester sessions, in the recorded corpus then had `devenv`
> with no engine. `layers/devenv` therefore ships `pkgs.nix` as well. When the
> runtime does inject its own, both resolve to the same shared store, so the
> layer's copy only decides which client version runs.

## Current state (why this is safe to change)

- The runtime keeps its own local store at `$RIG_DATA_DIR/store` and fills it
  with `nix copy --from <cache> --to local?root=$RIG_DATA_DIR/store`
  (`runtime-rs/crates/rig-core/src/nix/cache.rs`).
- `bwrap.rs::nix_store_bind` read-only-binds `$RIG_DATA_DIR/store/nix/store`
  onto `/nix/store`; `/nix/var/nix` is not mounted, so Nix cannot write.
- On a non-Nix host the only host dependency is the `nix` executable the
  runtime shells out to (`resolve_nix` → `~/.local/bin/nix`, a nix-portable
  binary). The session contract — `/nix/store` = `$RIG_DATA_DIR/store/nix/store`
  — is identical on every host.

## Spike (2026-10-08, discworld, Lix 2.95.3)

Validated the mechanism in a `--privileged` podman container and with
unprivileged `bwrap --overlay`:

| Check | Result |
|---|---|
| Overlayfs over shared store, unprivileged userns | works |
| bwrap 0.11 `--overlay-src … --overlay upper work /nix/store` | works, persistent upper |
| Empty session DB → lower path | "path does not exist" (no reuse) |
| Seeded DB (copy of shared `db/`) → lower path | valid, no fetch |
| Run lower-only binary through overlay | works |
| `nix store add-file` | lands in `upper` on host; lower untouched |

Findings folded into the design: bwrap must be ≥ 0.11 (the nix-portable bundled
`bwrap` on `PATH` lacks `--overlay-src`); the lower must contain the whole agent
closure (overlaying `/nix/store` hides the host store); the DB seed is what buys
reuse.

## Design

### Layer contents (`layers/devenv/`)

- `packages = [ pkgs.nix pkgs.devenv ]` (the original `[ pkgs.devenv ]`, which
  left `nix` to the runtime, is superseded by the 2026-11-15 amendment).
- `env` / `NIX_CONFIG` (static parts only):
  - `experimental-features = nix-command flakes`
  - `substituters = https://cache.slopkit.dev/slopkit https://cache.nixos.org`
  - `trusted-public-keys = slopkit:dfZ4b/kTj11uHKYX9P0rESOJe7xUdfWnwP/Kw9Jnvm4= cache.nixos.org-1:6NCHdD59X431o0gWypbMrAURkbJ16ZPMQFGspcDShjY=`
- `sandbox.network.allow`: `cache.slopkit.dev`, `cache.nixos.org`,
  `*.cachix.org`, plus the project registries the devshell needs.
- `AGENTS.md`: one paragraph — enter the project with `devenv shell`, run its
  checks there; the store is an overlay over the shared store and the shared
  cache is Attic.

The per-session store URL contains the session id, so the **runtime** injects
it (it already injects `CI_PROJECT_DIR` and friends). The layer carries only
the static config.

### Runtime store lifecycle (`slopkit/rig`)

On session create (nix backend):

1. Create `$RIG_DATA_DIR/sessions/<id>/nix/{upper,work,state}`.
2. Mount the overlay in bwrap:
   `--overlay-src <shared>/nix/store --overlay <sess>/nix/upper <sess>/nix/work /nix/store`
   (bwrap ≥ 0.11). Bind **only** the overlay at `/nix/store`; never bind the
   shared store's host path or its DB into the session.
3. Seed the session DB: copy the shared store's `db/` into
   `sessions/<id>/nix/state/db` (or `nix-store --load-db` from a registration
   dump).
4. Inject `NIX_CONFIG`/env:
   `store = local?root=/&state=<sess>/nix/state&log=<sess>/nix/log`,
   plus the layer's substituters/keys and `experimental-features`.
5. Enforce the upper cap (see Security).

On session stop / wipe / recycle, before deleting the upper:

1. Enumerate the store paths the session added (objects in `upper`).
2. Verify provenance with the **runtime's** nix: a path qualifies only if its
   signature verifies against a trusted upstream key (`cache.nixos.org-1`, a
   configured Cachix key) using the runtime's own trusted key set — **not** the
   session DB.
3. `attic push slopkit <paths>` (after `attic login slopkit
   https://cache.slopkit.dev "$ATTIC_TOKEN"`), using the runtime's scoped token.

Promotion reads the session's store and writes only Attic, never the shared
lower. The sandbox never receives the token; only the runtime process holds it.

### Attic push credential

- Mint a scoped push-only token for the `slopkit` cache with `atticadm`
  (same mechanism as `nix-configs/scripts/mint-attic-push-token.sh`, but
  `--push slopkit` instead of `--push wito`). The signing secret stays where it
  already lives (`nix-secrets/agentix/attic.yaml`); no new key is created.
- Store the token as a masked, protected **GitLab CI/CD variable** on
  `slopkit/agency` (the name is `ATTIC_TOKEN`, matching the child-project
  convention in `slopkit/cram`).
- `slopkit/rig` `deploy.nix` forwards it to the runtime:
  `ATTIC_TOKEN = variables.ATTIC_TOKEN;` (alongside `RIG_RUNTIME_TOKEN`).
- The runtime image adds `attic-client`; promotion runs
  `XDG_CONFIG_HOME=<writable> attic login … && attic push slopkit <paths>`,
  exactly as the `slopkit/cram` release job does.

Neither the agent session nor its sandbox environment sees the token.

### Cachix keys

Cachix caches sign with per-cache keys. The key list is configuration (a
deploy variable), defaulting to the public `cache.nixos.org-1` key plus any
SlopKit-pinned Cachix keys. A path with no matching upstream signature is not
promoted.

## Security

**Lower store integrity.**

- Through the merged `/nix/store`, a session cannot modify the lower. Overlayfs
  routes every create/write to the upper (copy-up) and every delete to a
  whiteout in the upper; the lower inode tree is never written.
- **Hard requirement:** the runtime must not bind the shared store's host path,
  `$RIG_DATA_DIR`, or the shared store DB into the session — only the overlay
  at `/nix/store`. (The spike's `--dev-bind / /` *would* expose them and is not
  a production pattern.) The runtime's current binds do not expose `/data`.
- The session DB is per-session; the shared DB is never exposed, so a session
  cannot corrupt the validity store other sessions depend on.

**Runtime privilege.**

- Out of scope here. Whether the runtime pod keeps `privileged = true` or moves
  to a scoped seccomp profile is tracked in a separate spec (slopkit/rig).
- The design needs user+mount-namespace creation and the ability to mount
  overlayfs; it does not need host root. That is the input to the separate
  privilege spec.

**Kernel attack surface.**

- Mounting overlayfs in an unprivileged user namespace is new surface
  (CVE-2023-0386 copy-up setuid, CVE-2021-3493). The kernel must carry the
  fixes; the session's bwrap userns is the boundary. This is the main cost of
  choosing overlayfs over the current read-only bind.

**Lower mutation policy and failover.**

- The design **accepts** that the runtime may add to or GC the shared lower
  while sessions run. Adds are usually invisible through a live overlay
  (negative-dentry caching); the session then re-substitutes from Attic.
- Modifying or deleting lower paths can surface `ESTALE` / `EIO` in a session.
  Failover, in the `devenv` layer's nix/devenv wrapper:
  1. Remove the path from the session DB (`nix store delete` on the session
     store) so Nix no longer treats the stale inode as valid;
  2. re-realize it — substitute from Attic (`nix copy`) or let the next op
     copy-up a fresh file into the upper;
  3. `nix store repair` as the fallback if the handle is still stale.
- A full overlay remount is the guaranteed fix and is deliberately avoided.
  If failover proves insufficient, the runtime can recreate the session's
  overlay at the next turn boundary.

**Resource limits.**

- The upper is the only writable store surface, so a session can fill it.
  **bwrap cannot cap on-disk usage**: `--size` applies only to `--tmpfs`
  (RAM-backed, lost on restart), and `--tmp-overlay` has no size knob.
- Baseline: a runtime **soft cap** — watch the upper's size, `nix store gc` the
  session store on a schedule, and stop the session if it stays over a limit.
- Where the backing filesystem supports it, apply a **hard quota** to the
  session upper directory: project quota on ext4/XFS, qgroup on btrfs. Detect
  and use opportunistically; no filesystem is assumed.
- Loopback images are not usable: they need init-ns `CAP_SYS_ADMIN`, which the
  unprivileged session does not have.

**Promotion provenance (hard requirement).**

- Nix stores signatures in the store DB, and the agent is root in its userns,
  so it **can edit its own session DB and forge signatures**. Promotion must
  therefore verify signatures with the runtime's own nix and trusted keys, not
  the session DB.
- Content-addressing bounds the damage: bytes cannot be made to hash to an
  existing path, so this is abuse/DoS (pushing valid but unwanted paths,
  bloating Attic), not code-execution poisoning. Verification still blocks it.
- The Attic token lives only in the runtime process; the sandbox never gets it.

## Host-agnosticism

- The layer ships `nix` as well as `devenv` (superseded 2026-11-15: it
  originally shipped no `nix` and relied on the runtime's injection), so it
  works whatever the host resolves.
- The store is the runtime's own `$RIG_DATA_DIR/store`, populated and overlaid
  the same way on NixOS (agentix, discworld, both Lix) and on a plain Linux
  host (where the runtime's `nix` is nix-portable).
- `nix-portable` is **not** used inside the session. It always keeps its own
  store at `$NP_LOCATION/.nix-portable/nix/store` and binds it at `/nix` inside
  its wrapper; it does not reuse a host `/nix/store`, even when one exists. That
  second store would fight the overlay. Only the runtime process may use it, and
  only to write `local?root=`.
- Attic is reached over HTTPS, so the shared cache needs no local filesystem.
- `local-overlay-store` is deliberately not used (see Summary).

## Risks and open questions

- **bwrap version.** Persistent overlay needs bwrap ≥ 0.11. The nix-portable
  bundled `bwrap` on `PATH` lacks `--overlay-src`; `resolve_bwrap` prefers
  `PATH`. The runtime must use the session-root `pkgs.bubblewrap` (or a pinned
  bwrap), not the PATH one.
- **Kernel support.** Overlayfs in an unprivileged userns is required. Fallback:
  a narrowed-privilege runtime, or `fuse-overlayfs`.
- **Runtime privilege.** Out of scope; separate spec in slopkit/rig.
- **Nix version drift.** Runtime-provided nix varies (host Lix vs nix-portable
  2.20.6). The DB-seed + overlay path works on both; document the minimum.
- **Signature coverage.** Unsigned upstream paths are never promoted;
  acceptable, they re-fetch.
- **Upper cap mechanism.** Runtime soft cap everywhere; filesystem quota where
  available. No filesystem is assumed.
- **Stale lower handles.** Accepted; mitigated by the failover above.
- **`attic-client`.** The runtime image must include it, or shell out to a
  pinned `nix run`.

## Affected files

- `slopkit/rig`: `runtime-rs/crates/rig-runtime-core/src/bwrap.rs` (overlay args,
  bwrap resolution), `…/backends/nix.rs`, `…/session_fs.rs`, lifecycle
  wipe/recycle (upper cap + provenance verification); `runtime-rs/crates/rig-core/src/nix/`
  (Attic push); `deploy.nix` (Attic token, `attic-client`, bwrap version,
  privilege profile).
- `slopkit/agency`: new `layers/devenv/`; `agents/agency-tester/{default,flake}.nix`;
  `agents/agency-developer/{default,flake}.nix`; root `flake.nix`
  `layerModules` + the tester/developer checks.
