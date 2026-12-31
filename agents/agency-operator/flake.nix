{
  description = "rig agent: agency-operator — chat-driven multi-repo orchestrator";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    kit.url = "git+https://gitlab.techtailors.net/slopkit/rig?ref=main";
    memory.url = "git+https://gitlab.techtailors.net/slopkit/mem?ref=main&dir=rig/layers/memory";
    memory-services.url = "git+https://gitlab.techtailors.net/slopkit/mem?ref=main&dir=rig/layers/memory-services";
    ask.url = "git+https://gitlab.techtailors.net/slopkit/smartass?ref=main&dir=rig/layers/ask";
    protector.url = "git+https://gitlab.techtailors.net/slopkit/protector?ref=main";
  };

  outputs =
    {
      nixpkgs,
      kit,
      protector,
      ...
    }@inputs:
    import ../role-outputs.nix {
      inherit nixpkgs kit inputs;
      role = "operator";
      description = "Agency operator: chat-driven multi-repo orchestrator.";
      # `opencode` is the work service. There is no `flue` entry here, and the
      # base map in role-outputs.nix still carries `flue` — it is unused because
      # the operator agent module composes neither `agency` nor `flue`.
      extraLayerModules = {
        quickpage = import ../../layers/quickpage/default.nix;
        inherit (kit.layers) opencode gitlab agent-browser;
        chromium = import ../../layers/chromium/default.nix;
        writing = import ../../layers/writing/default.nix;
        operator-skills = import ../../layers/operator-skills/default.nix;
        brave-search = import ../../layers/brave-search/default.nix;
        protector = import ../../layers/protector/default.nix { inherit protector; };
        superpowers = (import ../../layers/fetched-skills/default.nix).superpowers;
        osmani-browser = (import ../../layers/fetched-skills/default.nix).osmani-browser;
        osmani-security = (import ../../layers/fetched-skills/default.nix).osmani-security;
        impeccable = (import ../../layers/fetched-skills/default.nix).impeccable;
        mattpocock-research = (import ../../layers/fetched-skills/default.nix).mattpocock-research;
        operator-kit = import ../../layers/operator-kit/default.nix;
        devenv = import ../../layers/devenv/default.nix;
      };
    };
}
