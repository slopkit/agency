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

    env = {
      PORT = "8787";
      GITLAB_HOST = "gitlab.techtailors.net";
      # Prefer RELAY_GITLAB_TOKEN (user with access to every child group).
      # Fall back to group GAT — often scoped to one group and 404s others.
      GITLAB_TOKEN = variables.RELAY_GITLAB_TOKEN or
        variables.GITLAB_GROUP_ACCESS_TOKEN;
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
