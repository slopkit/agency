{ variables, ... }:
{
  app = {
    name = "kit-relay";
    type = "dockerfile";
    # Split-horizon host (modules/common/local-dns.nix extraHosts).
    domain = "kit.wito.dev";
    # GitLab must POST webhooks without Authelia.
    sso.enable = false;

    postgres.enable = false;
    storage.enable = false;

    env = {
      PORT = "8787";
      GITLAB_HOST = "gitlab.techtailors.net";
      # Group token: create pipelines on any child project from the webhook payload.
      GITLAB_TOKEN = variables.GITLAB_GROUP_ACCESS_TOKEN;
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
