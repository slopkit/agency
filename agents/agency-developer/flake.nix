{
  description = "rig agent: agency-developer — implement on the plan MR";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    kit.url = "git+https://gitlab.techtailors.net/slopkit/rig?ref=main";
  };

  outputs = { nixpkgs, kit, ... }:
    import ../role-outputs.nix {
      inherit nixpkgs kit;
      role = "developer";
      description = "Agency developer: implement on the plan MR.";
      extraLayerModules = {
        writing = import ../../layers/writing/default.nix;
        devenv = import ../../layers/devenv/default.nix;
        superpowers = (import ../../layers/fetched-skills/default.nix).superpowers;
      };
    };
}
