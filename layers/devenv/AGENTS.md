# devenv

Enter the cloned project's dev environment with `devenv shell` (or `devenv
test`) and run the project's checks there. The runtime provides `nix` and a
writable per-session store; `~/.config/nix/nix.conf` (shipped here) puts the
SlopKit Attic cache first, then `cache.nixos.org`.

`experimental-features = nix-command flakes` is already set. Do not hand-install
project toolchains — let `devenv` realize them from the project's own
`devenv.nix` or flake.
