# Shared outputs for an Agency role flake.
# Callers keep `inputs` in their own flake.nix so Nix can parse them statically.
# Role flakes pass extra layers via extraLayerModules (attrset of modules).
{
  role,
  nixpkgs,
  kit,
  # The role flake's inputs, for the layers that live in a product's repository.
  inputs,
  extraLayerModules ? { },
  ...
}:
let
  systems = [
    "x86_64-linux"
    "aarch64-linux"
  ];
  forAllSystems = nixpkgs.lib.genAttrs systems;
  layerModules = {
    base = kit.layers.base;
    flue = kit.layers.flue;
    git = kit.layers.git;
    unslop = kit.layers.unslop;
    agency = import ../layers/agency/default.nix;
    slopkit-feedback = import ../layers/slopkit-feedback/default.nix;
    rust-cache = import ../layers/rust-cache/default.nix;
    # mem's memory layer: the mem service and `ask`, wired into Flue. It
    # composes `memory-services` (the two services, no harness), which the
    # operator composes on its own.
    memory = inputs.memory.layer;
    memory-services = inputs.memory-services.layer;
    # Questions about the products' docs (slopkit/smartass).
    ask = inputs.ask.layer;
  }
  // extraLayerModules;
  agentModule = import ./agency-${role}/default.nix;
  materialize =
    { pkgs }:
    kit.lib.materializeAgent {
      inherit pkgs layerModules;
      inherit agentModule;
    };
  sessionRoot =
    { pkgs }:
    (kit.lib.forPkgs pkgs).sessionRootAgent {
      inherit layerModules agentModule;
    };
in
{
  agent = agentModule;

  packages = forAllSystems (
    system:
    let
      pkgs = nixpkgs.legacyPackages.${system};
    in
    {
      default = materialize { inherit pkgs; };
      root = sessionRoot { inherit pkgs; };
    }
  );
}
