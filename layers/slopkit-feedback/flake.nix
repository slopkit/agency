{
  description = "rig layer: slopkit-feedback — post feedback on SlopKit tools to Mob (community.slopkit.dev)";
  outputs = { self, ... }: {
    layer = import ./default.nix;
  };
}
