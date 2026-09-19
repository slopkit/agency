{
  description = "kit agent: agency-tester — preview verify, request fixes, or deploy-approve";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    kit.url = "git+https://gitlab.techtailors.net/slopkit/rig?ref=main";
  };

  outputs = { nixpkgs, kit, ... }:
    import ../role-outputs.nix {
      inherit nixpkgs kit;
      role = "tester";
      description = "Agency tester: preview verify, request fixes, or deploy-approve.";
      extraLayerModules = [
        kit.kitLayers.chromium
        kit.kitLayers.agent-browser
        (import ../../layers/fetched-skills/default.nix)
      ];
      extraStack = [ "agent-browser" "osmani-browser" ];
    };
}
