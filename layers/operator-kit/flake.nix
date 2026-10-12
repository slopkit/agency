{
  description = "rig layer: operator-kit — operator secrets, model, and shell tools (no Flue)";
  outputs = { self, ... }: {
    layer = import ./default.nix;
  };
}
