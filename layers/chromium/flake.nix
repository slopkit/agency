{
  description = "Agency layer: chromium (stock nixpkgs browser, from the binary cache)";
  outputs = { ... }: {
    layer = import ./default.nix;
  };
}
