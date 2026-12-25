# devenv

Run the project's commands and checks inside its dev environment: `devenv shell -- <command>`, or `devenv test`. Do not hand-install project toolchains: `devenv` realizes them from the project's own `devenv.nix` or flake, and a tool the project needs belongs there.

A check that ran outside the dev shell is not proof. When `nix`, `devenv` or a project tool is missing, name it, claim no green result, and keep the project's own runner (no `node -e` stand-in). Report the missing tool so the harness can be fixed.

## Installing a dependency

npm, crates.io, the Go module proxy and PyPI are reachable. Add a dependency with the project's own package manager and commit the lockfile change with the code that needs it. Install with lifecycle scripts off (`npm install --ignore-scripts`): this session holds the role's `GITLAB_TOKEN`, so a `postinstall` you have not read is code execution beside a credential.

## What survives a wake

A new or recycled session starts on a fresh checkout. `~/.cache/nix`, `~/.cache/devenv` and `~/.npm` survive; `node_modules`, `.devenv/state` and uncommitted edits do not, and a recycled session substitutes and evaluates again. Push a validated change as soon as it exists, and re-run a check whose result predates the recycle.
