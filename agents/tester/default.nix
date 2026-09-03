# `rig push` greps this directory for kitAgent.name; it does not eval role.nix.
# kitAgent = { name = "agency-tester"; };
import ../role.nix {
  role = "tester";
  description = "Agency tester: preview verify, request fixes, or deploy-approve.";
}
