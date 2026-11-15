# devenv

Enter the cloned project's dev environment with `devenv shell -- <command>` (or
`devenv test`) and run the project's checks there. `nix` ships in this layer and
`~/.config/nix/nix.conf` puts the SlopKit Attic cache first, then
`cache.nixos.org`; `experimental-features = nix-command flakes` is already set.
Do not hand-install project toolchains — let `devenv` realize them from the
project's own `devenv.nix` or flake.

## Prove a command ran

A check that ran outside the dev shell is not proof, and a missing binary is a
fact about this session, not about the project. When `nix`, `devenv`, or a
project tool is absent, name it and stop claiming a green result — do not
substitute `node -e` for the project's runner. Report the missing tool so the
harness can be fixed.

## Installing a dependency

The package registries are reachable: npm (`registry.npmjs.org`), crates.io,
the Go module proxy, PyPI, and the Rust toolchain host. Use the project's own
package manager and lockfile (`npm ci`/`npm install`, `cargo add`, `go get`,
`uv add`) and commit the lockfile change with the code that needs it. There is
no `pip install --user` into the image: a tool the project needs belongs in its
`devenv.nix` or flake.

Install with dependency lifecycle scripts off: `npm install --ignore-scripts`
resolves the tree and writes the lockfile, and anything else the manager would
run is left to the project's CI, under its own controls. This session holds the
role's `GITLAB_TOKEN`, so a `postinstall` from a package you have not read is
code execution beside a credential.

## What survives a wake

A new session, and a recycled one, starts on a fresh checkout. `~/.cache/nix`,
`~/.cache/devenv`, and `~/.npm` are preserved so substitution and install are
cheap; `node_modules`, `.devenv/state`, and any uncommitted edit are not. The
Nix store's upper layer belongs to one session, so a recycled session starts
again from the shared store: expect substitution and evaluation to run again,
and re-run a check whose result predates the recycle rather than trusting it.
Push a validated change as soon as it exists, and re-run the install when a
lock directory is gone.
