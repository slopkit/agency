# agent.name = agency-planner
{ layers, ... }:
{
  imports = [
    (import ../role.nix {
      role = "planner";
      description = "Agency planner: deepen draft epic and task plans.";
    })
  ];
  agent.compose = [
    layers.writing
    layers.osmani-security
    layers.quickpage
  ];
}
