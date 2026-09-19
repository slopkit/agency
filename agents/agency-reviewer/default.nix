# `rig push` greps this directory for kitAgent.name; it does not eval role.nix.
# kitAgent = { name = "agency-reviewer"; };
{ ... }:
{
  imports = [
    (import ../role.nix {
      role = "reviewer";
      description = "Agency reviewer: request changes or approve.";
    })
  ];
  agent.stack = [ "osmani-security" ];
  agent.layers.osmani-security.enable = true;
}
