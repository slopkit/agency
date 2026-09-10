# `rig push` greps this directory for kitAgent.name; it does not eval role.nix.
# kitAgent = { name = "agency-developer"; };
{ ... }:
{
  imports = [
    (import ../role.nix {
      role = "developer";
      description = "Agency developer: implement on the plan MR.";
    })
  ];
  agent.stack = [ "superpowers" ];
  agent.layers.superpowers.enable = true;
}
