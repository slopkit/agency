# devenv: the CLI plus the Nix substituter/experimental config a session needs
# to enter a cloned project's dev environment.
#
# Standalone (no compose): the runtime provides `nix` and the writable
# per-session store; this layer adds the tool and the SlopKit cache config.
{ lib, layers, pkgs, ... }:
{
  description = "devenv CLI plus Nix substituter/experimental config for project dev environments.";

  packages = [ pkgs.devenv ];

  sandbox = {
    network.allow = [
      { domain = "cache.slopkit.dev"; }
      { domain = "cache.nixos.org"; }
      { domain = "*.cachix.org"; }
      { domain = "gitlab.techtailors.net"; }
      { domain = "*.gitlab.techtailors.net"; }
      { domain = "github.com"; }
      { domain = "*.githubusercontent.com"; }
      { domain = "codeload.github.com"; }
    ];
    fs.writeAllow = [ "$HOME" "/workspace" ];
  };

  files.".config/nix/nix.conf" = {
    source = ./nix.conf;
    mergeable = false;
  };

  files."AGENTS.md" = {
    source = ./AGENTS.md;
    mergeable = true;
  };

  lifecycle.keepPaths = [
    ".cache/devenv"
    ".local/share/devenv"
    ".local/state/devenv"
  ];
}
