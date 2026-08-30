{ variables, ... }:
{
  app = {
    name = "kit-relay";
    type = "dockerfile";
    # Public SlopKit host (Push rootDomain slopkit.dev).
    domain = "relay.slopkit.dev";
    # GitLab must POST webhooks without Authelia.
    sso.enable = false;

    postgres.enable = false;
    storage.enable = false;

    # Shared by acceptor (and any future components in this app).
    env = {
      PORT = "8787";
      GITLAB_HOST = "gitlab.techtailors.net";
      # Prefer RELAY_GITLAB_TOKEN (user with access to every child group).
      # Fall back to group GAT — often scoped to one group and 404s others.
      GITLAB_TOKEN = variables.RELAY_GITLAB_TOKEN or
        variables.GITLAB_GROUP_ACCESS_TOKEN;
      # In-cluster Postgres (db-operator → postgresql.postgresql.svc).
      # Group FLUE_DATABASE_URL stays @127.0.0.1 for discworld kubectl-postgres-tunnel.
      FLUE_DATABASE_URL =
        "postgres://${variables.FLUE_PG_USER}:${variables.FLUE_PG_PASSWORD}@postgresql.postgresql.svc.cluster.local:5432/${variables.FLUE_PG_DATABASE}?sslmode=disable";
      DATABASE_URL =
        "postgres://${variables.FLUE_PG_USER}:${variables.FLUE_PG_PASSWORD}@postgresql.postgresql.svc.cluster.local:5432/${variables.FLUE_PG_DATABASE}?sslmode=disable";
    };

    resources = {
      cpu = "50m";
      memory = "128Mi";
    };

    replicas = 1;

    components = {
      relay = {
        dockerfile = "relay/Dockerfile";
        port = 8787;
        healthPath = "/health";
        prefix = [ "/" ];
      };
    };
  };
}
