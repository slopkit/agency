{
  description = "rig layers: pinned GitHub skills for Agency roles";
  outputs = { self, ... }: {
    layers = import ./default.nix;
  };
}
