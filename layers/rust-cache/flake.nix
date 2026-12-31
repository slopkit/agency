{
  description = "rig layer: rust-cache — read access to the shared cache of compiled Rust code";
  outputs = { ... }: {
    layer = import ./default.nix;
  };
}
