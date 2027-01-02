# kit-relay-cloud: the hosted relay at relay.cloud.slopkit.dev.
#
# Same image as deploy.nix (kit-relay), in hosted mode (`KIT_HOSTED=1`, see
# relay/README.md § Hosted mode): no env tenant, one public GitHub App for
# every tenant, invite only. Tenants bring their own Rig runtime and model
# keys, so nothing here is SlopKit's own forge token, runtime or model key.
#
# Every App setting lives in OpenBao at `secret/platform/github-app` and is
# named here by reference; the pod reads it with Kubernetes auth as role
# `kit-relay-cloud`. The relay resolves the App id and slug and the console's
# OAuth client at start (`resolveEnvRefs`), and the key and webhook secret on
# use, so no CI variable carries them.
{ variables, ... }:
{
  app = {
    name = "kit-relay-cloud";
    type = "dockerfile";
    domain = "relay.cloud.slopkit.dev";
    # GitHub must POST webhooks without Authelia.
    sso.enable = false;

    # Its own database (db-operator `Database` on the shared instance). Push
    # puts `DATABASE_URL` in the pod through the `kit-relay-cloud-db-creds`
    # Secret; the relay reads `FLUE_DATABASE_URL` first and falls back to it,
    # so nothing here names a DSN. It holds the tenants, the invite list and
    # waitlist, the console sessions and the event log.
    postgres.enable = true;
    storage.enable = false;

    env = {
      PORT = "8787";
      KIT_HOSTED = "1";
      KIT_FORGE = "github";
      KIT_CONSOLE_FORGE = "github";

      BAO_ADDR = "http://openbao.openbao.svc:8200";
      BAO_K8S_ROLE = "kit-relay-cloud";

      KIT_GITHUB_APP_ID = "bao://platform/github-app#app_id";
      KIT_GITHUB_APP_SLUG = "bao://platform/github-app#slug";
      KIT_GITHUB_APP_KEY_REF = "bao://platform/github-app#private_key";
      KIT_GITHUB_APP_WEBHOOK_SECRET_REF = "bao://platform/github-app#webhook_secret";
      # The App's user sign-in is the console's OAuth client.
      KIT_CONSOLE_OAUTH_CLIENT_ID = "bao://platform/github-app#client_id";
      KIT_CONSOLE_OAUTH_CLIENT_SECRET = "bao://platform/github-app#client_secret";

      # `<login>:<numeric GitHub user id>`: admins are matched on the id, so
      # someone who registers a renamed admin's login is not one; the login is
      # only a label. Any other form admits nobody. 2626131 is what
      # `gh api users/wito-dev --jq .id` returned on 2026-12-24 (account
      # created 2012-10-22).
      KIT_HOSTED_ADMINS = "wito-dev:2626131";
      KIT_HOSTED_RUNTIMES = builtins.toJSON [
        {
          name = "shared";
          label = "SlopKit shared";
          url = "https://rig-runtime.slopkit.dev";
          tokenRef = "bao://platform/runtime/shared#token";
          triggerTokenRef = "bao://platform/runtime/shared#trigger";
        }
      ];
      # agentix's public address; private ranges are always refused.
      KIT_HOSTED_BLOCKED_NETS = "51.255.95.233/32";

      # Public origin: the OAuth redirect, the CSRF origin check, and the base
      # of each tenant connection's own hook URL.
      RELAY_PUBLIC_ORIGIN = "https://relay.cloud.slopkit.dev";
      RELAY_ALLOWED_ORIGINS = "https://relay.cloud.slopkit.dev";

      # Full SHA so a wait can tell this revision from an old Ready pod.
      RELAY_GIT_COMMIT = variables.CI_COMMIT_SHA;
    }
    // (
      # `KIT_CONSOLE_SECRET` encrypts the GitHub tokens the console stores.
      # Without it the console refuses sign-in and the webhooks still work.
      # Left out when unset, because Push rejects an empty app.env value.
      let
        consoleSecret = variables.KIT_CLOUD_CONSOLE_SECRET or "";
      in
      if consoleSecret == "" then { } else { KIT_CONSOLE_SECRET = consoleSecret; }
    );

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
        # A stopping relay waits up to 300 s for the wakes it already acked, then
        # 15 s for their failure notes (relay/shutdown.ts); the default 30 s cut
        # those dispatches off mid-trigger.
        deploy.terminationGracePeriodSeconds = 330;
      };
    };
  };
}
