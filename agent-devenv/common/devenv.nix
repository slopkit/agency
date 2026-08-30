{ pkgs, ... }:

# Shared packages for agent sandboxes. Workers keep the env warm with
# `devenv shell -- sleep infinity` (see src/worker/warm.ts) — no `devenv up`
# / processes.keepalive needed for the keep-alive path.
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
