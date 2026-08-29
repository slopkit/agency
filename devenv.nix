{ pkgs, ... }:

{
  packages = with pkgs; [
    podman
    git
  ];

  languages.javascript = {
    enable = true;
    package = pkgs.nodejs_26;
  };

  # Project-global default model (agents must not override per-role).
  # Child projects / CI still override via FLUE_MODEL or .slopkit/config.ts.
  env.FLUE_MODEL = "deepseek/deepseek-v4-flash";

  enterShell = ''
    echo "SlopKit agency devenv: Node $(node -v), npm $(npm -v), FLUE_MODEL=$FLUE_MODEL"
  '';
}
