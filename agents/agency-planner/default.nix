# `rig push` greps this directory for kitAgent.name; it does not eval role.nix.
# kitAgent = { name = "agency-planner"; };
import ../role.nix {
  role = "planner";
  description = "Agency planner: deepen draft epic and task plans.";
}
