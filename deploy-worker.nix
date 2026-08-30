{ variables, ... }:
# Kit agent workers — separate Push app so MR review apps keep acceptor-only
# deploy.nix (preview clears app.domain but not component domains).
#
# Worker image: ghcr.io/cachix/devenv + Node 26 (see worker/Dockerfile).
# Wire CACHIX_AUTH_TOKEN / CACHIX_CACHE for Nix binary cache substitution.
{
  app = {
    name = "kit-agent-worker";
    type = "dockerfile";
    # No public webhook surface; hostname is for Push/Traefik only.
    domain = "kit-agent-worker.slopkit.dev";
    sso.enable = false;

    postgres.enable = false;

    build.dockerfile = "worker/Dockerfile";

    # 50Gi PVC for per-(project, MR, role) sandboxes.
    storage = {
      enable = true;
      size = "50Gi";
      path = "/var/lib/kit-agent";
    };

    env = {
      GITLAB_HOST = "gitlab.techtailors.net";
      KIT_AGENCY_ROOT = "/opt/agency";
      KIT_AGENT_SANDBOX_ROOT = "/var/lib/kit-agent";
      KIT_USE_DEVENV = "1";
      # Apply kit_agent_jobs schema on boot (idempotent).
      KIT_QUEUE_MIGRATE = "1";

      FLUE_DATABASE_URL = variables.FLUE_DATABASE_URL;
      DATABASE_URL = variables.FLUE_DATABASE_URL;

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

      # Nix binary cache (optional — only set when group vars exist).
      CACHIX_AUTH_TOKEN = variables.CACHIX_AUTH_TOKEN or "";
      CACHIX_CACHE = variables.CACHIX_CACHE or "";
    };

    resources = {
      cpu = "1000m";
      memory = "2Gi";
    };

    # RWO PVC — single replica until ReadWriteMany is available.
    replicas = 1;
  };
}
