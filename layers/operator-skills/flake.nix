{
  description = "rig layer: operator-skills — Agency workflow skills plus write-tech docs skills";
  outputs = { self, ... }: {
    layer = import ./default.nix;
  };
}
