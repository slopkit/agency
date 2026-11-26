{
  description = "Agency layer: chromium (stock nixpkgs browser, from the binary cache)";
  outputs = { self, ... }: {
    layer = import ./default.nix;
  };
}
