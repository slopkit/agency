# `rig push` greps this directory for kitAgent.name; it does not eval role.nix.
# kitAgent = { name = "agency-documenter"; };
{ ... }:
{
  imports = [
    (import ../role.nix {
      role = "documenter";
      description = "Agency documenter: inventory docs after merge, write or skip, one source-MR note.";
    })
  ];
  agent.stack = [ "persona-documenter" ];
  agent.layers.persona-documenter.enable = true;
}
