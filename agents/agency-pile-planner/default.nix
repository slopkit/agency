# agent.name = agency-pile-planner
{ layers, ... }:
{
  imports = [
    (import ../pile-role.nix {
      role = "planner";
      description = "Agency's planner in a Pile Thread: turn the request into a plan.";
    })
  ];
  agent.compose = [
    layers.writing
    layers.osmani-security
    layers.pile-stage-plan
  ];
}
