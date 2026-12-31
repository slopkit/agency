# The layers that Agency's images for Pile compose. Each image takes its own
# from here; what it does not compose is not built.
{ kit, inputs }:
let
  fetchedSkills = import ../layers/fetched-skills/default.nix;
in
{
  inherit (kit.layers)
    agent-browser
    deepseek
    opencode
    pile
    shell
    ;
  hunt = inputs.hunt.layer;
  inherit (fetchedSkills) impeccable osmani-browser osmani-security;
  chromium = import ../layers/chromium/default.nix;
  devenv = import ../layers/devenv/default.nix;
  # One Node in the image, as in the tester's.
  node = import ./agency-tester/hunt-node.nix { base = kit.layers.node; };
  pile-client = import ../layers/pile-client/default.nix;
  pile-roles = import ../layers/pile-roles/default.nix;
  rust-cache = import ../layers/rust-cache/default.nix;
  review-writing = import ../layers/review-writing/default.nix;
  writing = import ../layers/writing/default.nix;
}
// import ../layers/pile-stages/default.nix
