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

  enterShell = ''
    echo "SlopKit agency devenv: Node $(node -v), npm $(npm -v)"
  '';
}
