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
      RIG_RUNTIME_URL = "https://rig-runtime.slopkit.dev";
      RIG_RUNTIME_TOKEN = variables.RIG_RUNTIME_TOKEN;
      # Inbound webhook auth. Must match the token registered on every project
      # hook (ensure-webhook / defaultEnsureWebhook). The relay fails closed
      # when this is unset.
      KIT_WEBHOOK_TOKEN = variables.KIT_WEBHOOK_TOKEN or "";
      # Forwarded to steward sessions on create (see stewardCreateEnv).
      KIT_TOKEN_STEWARD = variables.KIT_TOKEN_STEWARD or "";
      BRAVE_API_KEY = variables.BRAVE_API_KEY or "";
      # Full SHA so integration can wait for this revision (not an old Ready pod).
      RELAY_GIT_COMMIT = variables.CI_COMMIT_SHA;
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
