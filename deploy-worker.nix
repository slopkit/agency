{ variables, ... }:
# Kit agent workers — separate Push app so MR review apps keep acceptor-only
# deploy.nix (preview clears app.domain but not component domains).
#
# Worker image: ghcr.io/cachix/devenv/devenv:main (2.x + SecretSpec) + Node 26.
# Nix substitutes from a local file cache on the PVC (`KIT_NIX_CACHE`).
{
  app = {
    name = "kit-agent-worker";
    type = "dockerfile";
    # No public webhook surface; hostname is for Push/Traefik only.
    domain = "kit-agent-worker.slopkit.dev";
    sso.enable = false;

    postgres.enable = false;

    build.dockerfile = "worker/Dockerfile";

    # 50Gi PVC for per-(project, MR, role) sandboxes + Nix file cache.
    storage = {
      enable = true;
      size = "50Gi";
      path = "/var/lib/kit-agent";
    };

    env = {
      GITLAB_HOST = "gitlab.techtailors.net";
      KIT_AGENCY_ROOT = "/opt/agency";
      KIT_AGENT_SANDBOX_ROOT = "/var/lib/kit-agent";
      # Shared Nix binary cache on the PVC (file:// substituter + post-build-hook).
      KIT_NIX_CACHE = "/var/lib/kit-agent/nix-cache";
      KIT_USE_DEVENV = "1";
      # Apply kit_agent_jobs schema on boot (idempotent).
      KIT_QUEUE_MIGRATE = "1";

      # In-cluster Postgres (db-operator → postgresql.postgresql.svc).
      # Group FLUE_DATABASE_URL stays @127.0.0.1 for discworld kubectl-postgres-tunnel.
      FLUE_DATABASE_URL =
        "postgres://${variables.FLUE_PG_USER}:${variables.FLUE_PG_PASSWORD}@postgresql.postgresql.svc.cluster.local:5432/${variables.FLUE_PG_DATABASE}?sslmode=disable";
      DATABASE_URL =
        "postgres://${variables.FLUE_PG_USER}:${variables.FLUE_PG_PASSWORD}@postgresql.postgresql.svc.cluster.local:5432/${variables.FLUE_PG_DATABASE}?sslmode=disable";

      # Fallback clone / preflight token when a role PAT is missing.
      GITLAB_TOKEN = variables.RELAY_GITLAB_TOKEN or
        variables.GITLAB_GROUP_ACCESS_TOKEN;

      # Per-agent PATs (SecretSpec / Flue). Group CI vars must not be protected.
      KIT_TOKEN_SCAFFOLDER = variables.KIT_TOKEN_SCAFFOLDER;
      KIT_TOKEN_PLANNER = variables.KIT_TOKEN_PLANNER;
      KIT_TOKEN_DEVELOPER = variables.KIT_TOKEN_DEVELOPER;
      KIT_TOKEN_REVIEWER = variables.KIT_TOKEN_REVIEWER;
      KIT_TOKEN_TESTER = variables.KIT_TOKEN_TESTER;

      # Default model provider (agent-devenv/secretspec.toml).
      DEEPSEEK_API_KEY = variables.DEEPSEEK_API_KEY;

      # SecretSpec provider for sandbox devenv (values from this K8s Secret).
      SECRETSPEC_PROVIDER = "env";
    };

    # No resources.* — let the cluster defaults / node capacity apply.

    # RWO PVC — single replica until ReadWriteMany is available.
    replicas = 1;
  };
}
