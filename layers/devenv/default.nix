# devenv: the CLI and the Nix engine a session needs to enter a cloned
# project's dev environment, plus the caches and package registries that make
# installing project dependencies possible.
#
# Standalone (no compose): the layer ships `nix` as well as `devenv`. The
# runtime injects its own `nix` into PATH when it can resolve one that lives in
# the shared store (`ensure_store_nix`), but that injection is optional: on a
# host whose nix is a nix-portable launcher outside `/nix/store` it resolves to
# nothing, and the session then has `devenv` with no engine. All 33 janitor
# sessions in the recorded corpus hit that state — eight probed `which nix` and
# found nothing — and the tester sessions hit it too. Shipping nix in the layer
# makes `devenv shell` work whatever the host resolves, and when the runtime
# does inject its own it is the same store, so the two agree.
{ pkgs, ... }:
{
  description = "devenv CLI, Nix engine, package registries, and substituter config for project dev environments.";

  packages = [
    pkgs.nix
    pkgs.devenv
    # Scripts in project docs and in agent instructions reach for these; a
    # session without them spends turns rewriting a text pipeline in rg/awk.
    pkgs.jq
    pkgs.python3
    pkgs.gnutar
  ];

  sandbox = {
    network.allow = [
      # Substituters and flake inputs.
      { domain = "cache.slopkit.dev"; }
      { domain = "cache.nixos.org"; }
      { domain = "*.cachix.org"; }
      { domain = "gitlab.techtailors.net"; }
      { domain = "*.gitlab.techtailors.net"; }
      { domain = "github.com"; }
      { domain = "*.githubusercontent.com"; }
      { domain = "codeload.github.com"; }
      # Package registries: adopting a dependency is part of the refactor lane,
      # so the install has to be able to reach the registry from the session.
      # Named hosts only: `*.npmjs.org` would also admit `www.npmjs.com` and the
      # rest of the domain, and `registry.npmjs.org` is what an install dials.
      { domain = "registry.npmjs.org"; }
      { domain = "registry.yarnpkg.com"; }
      { domain = "crates.io"; }
      { domain = "index.crates.io"; }
      { domain = "static.crates.io"; }
      { domain = "static.rust-lang.org"; }
      { domain = "proxy.golang.org"; }
      { domain = "sum.golang.org"; }
      { domain = "pypi.org"; }
      { domain = "files.pythonhosted.org"; }
    ];
    fs.writeAllow = [
      "$HOME"
      "/workspace"
    ];
  };

  files.".config/nix/nix.conf" = {
    source = ./nix.conf;
    mergeable = false;
  };

  files.".config/secretspec/config.toml" = {
    source = ./secretspec.toml;
    mergeable = false;
  };

  files."AGENTS.md" = {
    source = ./AGENTS.md;
    mergeable = true;
  };

  lifecycle.keepPaths = [
    # A recycled session keeps these and loses the checkout, so the next
    # `devenv shell` and `npm ci` substitute and unpack instead of re-downloading.
    ".cache/devenv"
    ".cache/nix"
    ".npm"
    ".local/share/devenv"
    ".local/state/devenv"
  ];
}
