# Shared Agency role agent module. Compose: unslop + agency (agency pulls flue+git).
{ role, description }:
{ layers, ... }:
let
  avatars = import ./avatars.nix;
in
{
  agent = {
    name = "agency-${role}";
    inherit description;
    avatar = avatars.${role} or "";
    compose = [ layers.unslop layers.agency ];
    services.flue.env.FLUE_AGENT_MODULE =
      "/lib/node_modules/@slopkit/agency/src/agents/${role}.ts";
  };
}
