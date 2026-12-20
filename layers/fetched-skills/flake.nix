{
  description = "rig layers: pinned GitHub skills for Agency roles";
  outputs = { ... }: {
    layers = import ./default.nix;
  };
}
