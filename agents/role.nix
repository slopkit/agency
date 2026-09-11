# Shared Agency role agent module. Stack: flue + git + unslop + local agency layer.
{ role, description }:
{ ... }:
let
  avatars = import ./avatars.nix;
in
{
  agent = {
    name = "agency-${role}";
    inherit description;
    avatar = avatars.${role} or "";
    stack = [ "flue" "git" "unslop" "agency" ];
    layers = {
      flue.enable = true;
      git.enable = true;
      unslop.enable = true;
      agency.enable = true;
    };
  };
}
