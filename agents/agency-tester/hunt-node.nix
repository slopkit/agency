# Hunt composes the kit's `node` layer, which packages Node 24. The agency layer
# ships Node 26, so the tester image would otherwise fail `buildEnv` with two
# `bin/node` paths. Keep the kit layer's sandbox and registry settings, but use
# Node 26 for the Step Host (and keep Bun, which Hunt's Bun runtime needs).
{ base }:
{ lib, pkgs, ... }:
{
  imports = [ base ];
  packages = lib.mkForce [
    pkgs.nodejs_26
    pkgs.bun
    pkgs.pnpm
    pkgs.yarn
    pkgs.typescript
    pkgs.eslint
    pkgs.prettier
  ];
}
