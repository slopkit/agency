{
  description = "@slopkit/agency — kit-relay deploy via slopkit/push";

  inputs = {
    push.url = "git+https://gitlab.techtailors.net/slopkit/push?ref=main";
    nixpkgs.follows = "push/nixpkgs";
  };

  outputs = { push, ... }:
    let
      agencyLayer = (import ./layers/agency/flake.nix).outputs {
        self = ./layers/agency;
      };
    in
    {
      lib.x86_64-linux = push.lib.x86_64-linux;
      inherit (agencyLayer) kitLayers kitLayerMeta;
    };
}
