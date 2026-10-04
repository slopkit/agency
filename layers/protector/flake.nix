{
  description = "Agency layer: protector (CLI binary + usage skill)";

  inputs.protector.url = "git+https://gitlab.techtailors.net/slopkit/protector?ref=main";

  outputs = { self, protector, ... }: {
    layer = import ./default.nix { inherit protector; };
  };
}
