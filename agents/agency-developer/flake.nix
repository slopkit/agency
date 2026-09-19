{
  description = "kit agent: agency-developer — implement on the plan MR";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    kit.url = "git+https://gitlab.techtailors.net/slopkit/rig?ref=main";
  };

  outputs = { nixpkgs, kit, ... }:
    import ../role-outputs.nix {
      inherit nixpkgs kit;
      role = "developer";
      description = "Agency developer: implement on the plan MR.";
      extraLayerModules = [ (import ../../layers/fetched-skills/default.nix) ];
      extraStack = [ "superpowers" ];
    };
}
