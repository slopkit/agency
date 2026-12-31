{
  description = "rig agent: agency-guardian — daily protector-backlog review";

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
      role = "guardian";
      description = "Agency guardian: daily protector-backlog review, spec + verified fix merge.";
      extraLayerModules = {
        quickpage = import ../../layers/quickpage/default.nix;
        writing = import ../../layers/writing/default.nix;
        protector = (import ../../layers/protector/default.nix { inherit protector; });
      };
    };
}
