{
  description = "rig layer: agency — secrets, network, and @slopkit/agency";
  outputs = { self, ... }: {
    layer = import ./default.nix;
  };
}
