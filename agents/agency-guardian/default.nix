# agent.name = agency-guardian
{ layers, ... }:
{
  imports = [
    (import ../role.nix {
      role = "guardian";
      description = "Agency guardian: daily protector-backlog review, spec + verified fix merge.";
    })
  ];
  agent.compose = [
    layers.protector
    layers.writing
    layers.quickpage
  ];
}
