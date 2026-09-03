# `rig push` greps this directory for kitAgent.name; it does not eval role.nix.
# kitAgent = { name = "agency-reviewer"; };
import ../role.nix {
  role = "reviewer";
  description = "Agency reviewer: request changes or approve.";
}
