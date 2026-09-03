{ pkgs, ... }:

# Shared packages for local Flue / agent devenv.
{
  packages = with pkgs; [
    git
    glab
  ];

  languages.javascript = {
    enable = true;
    package = pkgs.nodejs_26;
  };

  enterShell = ''
    echo "kit agent common: Node $(node -v), git $(git --version), glab $(glab --version 2>/dev/null | head -1)"
  '';
}
