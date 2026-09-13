{
  description = "kit agent: agency-documenter — inventory docs after merge";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    kit.url = "git+https://gitlab.techtailors.net/slopkit/rig?ref=main";
  };

  outputs = { nixpkgs, kit, ... }:
    import ../role-outputs.nix {
      inherit nixpkgs kit;
      role = "documenter";
      description = "Agency documenter: inventory docs after merge, write or skip, one source-MR note.";
      extraLayerModules = [ (import ../../layers/persona-documenter/default.nix) ];
      extraStack = [ "persona-documenter" ];
    };
}
