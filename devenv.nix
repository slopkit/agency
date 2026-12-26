{ pkgs, lib, ... }:

let
  # Same compiled CLI Agency CI downloads (slopkit/rig generic `rig/latest`).
  rigCliUrl = "https://gitlab.techtailors.net/api/v4/projects/slopkit%2Frig/packages/generic/rig/latest/rig-linux-x64";
in
{
  packages = with pkgs; [
    podman
    git
    curl
  ];

  languages.javascript = {
    enable = true;
    package = pkgs.nodejs_26;
  };

  # Project-global default model (agents must not override per-role).
  # Child projects / CI still override via FLUE_MODEL or .slopkit/config.ts.
  env.FLUE_MODEL = "deepseek/deepseek-v4-flash";
  # Discworld kubectl-postgres-tunnel binds cluster Postgres here.
  env.FLUE_PG_HOST = "127.0.0.1";

  # Cache under .devenv/state. Set RIG_REFRESH=1 to re-fetch, or RIG_CLI_URL to override.
  #
  # mkDefault: when this project is composed with slopkit/rig, that environment's
  # `rig` script wins. The download is the fallback for a standalone agency shell.
  scripts.rig.exec = lib.mkDefault ''
    set -euo pipefail
    dest="$DEVENV_ROOT/.devenv/state/bin/rig"
    url="''${RIG_CLI_URL:-${rigCliUrl}}"
    mkdir -p "$(dirname "$dest")"
    if [ "''${RIG_REFRESH:-}" = 1 ] || [ ! -x "$dest" ]; then
      echo "rig: fetching $url" >&2
      auth=()
      if [ -n "''${GITLAB_TOKEN:-}" ]; then
        # From stdin: an argument would show the token in `ps`.
        auth=(-H @-)
      fi
      curl -fsSL -H "Cache-Control: no-cache" "''${auth[@]}" "$url" -o "$dest" \
        <<<"PRIVATE-TOKEN: ''${GITLAB_TOKEN:-}"
      chmod +x "$dest"
    fi
    exec "$dest" "$@"
  '';

  enterShell = ''
    echo "SlopKit agency devenv: Node $(node -v), npm $(npm -v), rig $(command -v rig), FLUE_MODEL=$FLUE_MODEL"
  '';
}
