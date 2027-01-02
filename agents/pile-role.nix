# Shared module of Agency's images for SlopKit Pile, as ./role.nix is for the
# forges. One image for each role, with that role's tools and Stages alone.
#
# It carries no GitLab token, no Flue and no memory of the GitLab roles. Git and
# the Thread's tools come from rig's `pile` layer, with a token for each Turn.
{ role, description }:
{ layers, ... }:
{
  agent = {
    name = "agency-pile-${role}";
    inherit description;
    avatar = (import ./avatars.nix).${role};
    compose = [
      layers.shell
      layers.pile
      layers.pile-client
      layers.opencode
      layers.deepseek
      layers.unslop
      layers.pile-roles
      layers.rust-cache
    ];
  };
}
