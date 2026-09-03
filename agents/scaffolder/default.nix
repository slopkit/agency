# `rig push` greps this directory for kitAgent.name; it does not eval role.nix.
# kitAgent = { name = "agency-scaffolder"; };
import ../role.nix {
  role = "scaffolder";
  description = "Agency scaffolder: size specs, split to epics or one tiny task.";
}
