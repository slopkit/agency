# Chromium, as nixpkgs ships it.
#
# The kit layer this replaces extends nixpkgs with a slim-GStreamer overlay and
# trims the unwrapped payload afterwards. The trimming is cheap, but the overlay
# changes the derivation hash, so the binary cache can never serve it: the job
# compiles Chromium from source, which takes longer than the pipeline's timeout
# (1h, then 2h) and blocks every merge that touches the agency package.
#
# The stock package is in the cache: `nix build --dry-run nixpkgs#chromium`
# reports 244 paths to fetch and nothing to build. The cost is a larger closure
# and the desktop share files the kit layer was avoiding; the benefit is a layer
# that builds in seconds on a runner that has fetched it once.
#
# `flake.nix` must compute this layer's root — and `agent-browser`'s, which
# composes it — from this module. The kit publishes roots built against its own
# slim chromium, and reusing one of those compiles Chromium from source however
# clean the package below is: the root's closure, not this file, is what the
# publish builds.
{ pkgs, ... }:
{
  description = "Chromium from nixpkgs: the binary cache carries the build, so nothing compiles.";
  packages = [
    pkgs.chromium
  ];
}
