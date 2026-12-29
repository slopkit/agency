# agent.name = agency-scaffolder
{ layers, ... }:
{
  imports = [
    (import ../role.nix {
      role = "scaffolder";
      description = "Agency scaffolder: size specs, split to epics or one tiny task.";
    })
  ];
  agent.compose = [
    layers.writing
    layers.quickpage
  ];
}
