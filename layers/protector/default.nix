# Protector: ships the `protector` binary and its usage skill.
# Factory form — the caller injects the slopkit/protector flake.
{ protector }:
{ pkgs, ... }:
{
  description = "Protector CLI binary + usage skill for the guardian agent.";
  skills = [
    {
      name = "protector";
      path = ./SKILL.md;
    }
  ];
  packages = [ protector.packages.${pkgs.stdenv.hostPlatform.system}.default ];
}
