# agent.name = agency-janitor
{ layers, ... }:
{
  imports = [
    (import ../role.nix {
      role = "janitor";
      description = "Agency janitor: survey quality, ship structural refactors, plan larger ones.";
    })
  ];
  agent.compose = [
    layers.devenv
    layers.writing
    layers.review-writing
    layers.osmani-security
    layers.quickpage
  ];
}
