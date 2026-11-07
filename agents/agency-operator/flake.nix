{
  description = "rig agent: agency-operator — chat-driven multi-repo orchestrator";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    kit.url = "git+https://gitlab.techtailors.net/slopkit/rig?ref=main";
  };

  outputs = { nixpkgs, kit, ... }:
    import ../role-outputs.nix {
      inherit nixpkgs kit;
      role = "operator";
      description = "Agency operator: chat-driven multi-repo orchestrator.";
      # `opencode` is the work service. There is no `flue` entry here, and the
      # base map in role-outputs.nix still carries `flue` — it is unused because
      # the operator agent module composes neither `agency` nor `flue`.
      extraLayerModules = {
        writing = import ../../layers/writing/default.nix;
        inherit (kit.layers) opencode gitlab;
        operator-kit = import ../../layers/operator-kit/default.nix;
        devenv = import ../../layers/devenv/default.nix;
      };
    };
}
