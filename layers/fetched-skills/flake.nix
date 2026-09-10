{
  description = "kit layers: pinned GitHub skills for Agency roles";
  outputs = { self, ... }: {
    kitLayers = {
      superpowers = import ./default.nix;
      osmani-browser = import ./default.nix;
      osmani-security = import ./default.nix;
    };
    kitLayerMeta = {
      superpowers = {
        name = "superpowers";
        description = "obra/superpowers executing-plans + requesting-code-review (pinned fetchFromGitHub).";
        depends = [ ];
      };
      osmani-browser = {
        name = "osmani-browser";
        description = "addyosmani/agent-skills browser-testing-with-devtools (pinned fetchFromGitHub).";
        depends = [ ];
      };
      osmani-security = {
        name = "osmani-security";
        description = "addyosmani/agent-skills security-and-hardening (pinned fetchFromGitHub).";
        depends = [ ];
      };
    };
  };
}
