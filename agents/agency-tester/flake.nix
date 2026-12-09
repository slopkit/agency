{
  description = "rig agent: agency-tester — preview verify, request fixes, or deploy-approve";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    kit.url = "git+https://gitlab.techtailors.net/slopkit/rig?ref=main";
    mem.url = "git+https://gitlab.techtailors.net/slopkit/mem?ref=refs/tags/mem-v0.3.0";
    mem.inputs.nixpkgs.follows = "nixpkgs";
  };

  outputs = { nixpkgs, kit, mem, ... }:
    import ../role-outputs.nix {
      inherit nixpkgs kit mem;
      role = "tester";
      description = "Agency tester: preview verify, request fixes, or deploy-approve.";
      extraLayerModules = {
        quickpage = import ../../layers/quickpage/default.nix;
        agent-browser = kit.layers.agent-browser;
        chromium = import ../../layers/chromium/default.nix;
        devenv = import ../../layers/devenv/default.nix;
        osmani-browser = (import ../../layers/fetched-skills/default.nix).osmani-browser;
        impeccable = (import ../../layers/fetched-skills/default.nix).impeccable;
        # Hunt composes the kit's node layer and agent-browser (above). The
        # tester image already carries Node 26, so pin that layer's Node to 26
        # to avoid a `bin/node` buildEnv conflict.
        node = import ./hunt-node.nix { base = kit.layers.node; };
        hunt = kit.layers.hunt;
      };
    };
}
