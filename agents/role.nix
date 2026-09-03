# Shared Agency role agent module. Stack: flue + git + unslop + local agency layer.
{ role, description }:
{ lib, ... }:
{
  agent = {
    name = "agency-${role}";
    inherit description;
    stack = [ "flue" "git" "unslop" "agency" ];
    layers = {
      flue.enable = true;
      git.enable = true;
      unslop.enable = true;
      agency.enable = true;
    };
  };
}
