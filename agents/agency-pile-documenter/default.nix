# agent.name = agency-pile-documenter
{ layers, ... }:
{
  imports = [
    (import ../pile-role.nix {
      role = "documenter";
      description = "Agency's documenter in a Pile Thread: keep the docs true.";
    })
  ];
  agent.compose = [
    layers.review-writing
    layers.pile-stage-docs
  ];
}
