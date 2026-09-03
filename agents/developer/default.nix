# `rig push` greps this directory for kitAgent.name; it does not eval role.nix.
# kitAgent = { name = "agency-developer"; };
import ../role.nix {
  role = "developer";
  description = "Agency developer: implement on the plan MR.";
}
