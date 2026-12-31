{
  description = "rig agent: agency-documenter — inventory docs after merge";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    kit.url = "git+https://gitlab.techtailors.net/slopkit/rig?ref=main";
    memory.url = "git+https://gitlab.techtailors.net/slopkit/mem?ref=main&dir=rig/layers/memory";
    memory-services.url = "git+https://gitlab.techtailors.net/slopkit/mem?ref=main&dir=rig/layers/memory-services";
    ask.url = "git+https://gitlab.techtailors.net/slopkit/smartass?ref=main&dir=rig/layers/ask";
  };

  outputs =
    { nixpkgs, kit, ... }@inputs:
    import ../role-outputs.nix {
      inherit nixpkgs kit inputs;
      role = "documenter";
      description = "Agency documenter: inventory docs after merge, write or skip, one source-MR note.";
      extraLayerModules = {
        quickpage = import ../../layers/quickpage/default.nix;
        persona-documenter = import ../../layers/persona-documenter/default.nix;
      };
    };
}
