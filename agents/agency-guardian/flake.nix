{
  description = "rig agent: agency-guardian — daily protector-backlog review";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    kit.url = "git+https://gitlab.techtailors.net/slopkit/rig?ref=main";
    protector.url = "git+https://gitlab.techtailors.net/slopkit/protector?ref=main";
  };

  outputs =
    {
      nixpkgs,
      kit,
      protector,
      ...
    }:
    import ../role-outputs.nix {
      inherit nixpkgs kit;
      role = "guardian";
      description = "Agency guardian: daily protector-backlog review, spec + verified fix merge.";
      extraLayerModules = {
        quickpage = import ../../layers/quickpage/default.nix;
        writing = import ../../layers/writing/default.nix;
        protector = (import ../../layers/protector/default.nix { inherit protector; });
      };
    };
}
