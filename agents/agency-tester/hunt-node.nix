# Hunt composes the kit's `node` layer. That layer packages Node 24, while the
# agency layer already ships Node 26; a tester image that composed both failed
# `buildEnv` with two `bin/node` paths. Keep the kit layer's sandbox and
# registry settings, but let the agency layer supply Node and only add Bun here
# for Hunt Step Hosts written for the Bun runtime.
{ base }:
{ lib, pkgs, ... }:
{
  imports = [ base ];
  packages = lib.mkForce [ pkgs.bun ];
}
