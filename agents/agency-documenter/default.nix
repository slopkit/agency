# agent.name = agency-documenter
{ layers, ... }:
{
  imports = [
    (import ../role.nix {
      role = "documenter";
      description = "Agency documenter: inventory docs after merge, write or skip, one source-MR note.";
    })
  ];
  agent.compose = [
    layers.persona-documenter
    layers.quickpage
  ];
}
