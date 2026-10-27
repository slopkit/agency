# kit-relay: the acceptor's manifest.
#
# Every ref below is a group CI variable. `or ""` exists so `nix eval` works
# locally and is evaluation-only — CI proves the refs are present before this
# file ships: `kit:assert-secrets` (named red job) and the first script step of
# `deploy` in .gitlab-ci.yml both run scripts/assert-required-env.ts. Adding a
# `variables.<NAME>` here means adding NAME to `GUARD_REQUIRED_REFS`.
{ variables, preview ? false, previewName ? "", ... }:
let
  # Push names a review app `<app>-rev-<branch-slug>` and serves it under the
  # same root domain. Sign-in has to redirect there, not to production: a cookie
  # set on relay.slopkit.dev would never reach the host being reviewed.
  publicOrigin =
    if preview then "https://${previewName}.slopkit.dev"
    else "https://relay.slopkit.dev";
in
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
      # Flue Postgres DSN (group CI var). The silent-wake detector reads the
      # durable stream through it; unset turns the detector off rather than
      # fabricating a note.
      FLUE_DATABASE_URL = variables.FLUE_DATABASE_URL or "";
      # Per-role PATs. The relay forwards the matching one as the session's
      # `GITLAB_TOKEN` (steward on create via stewardCreateEnv, every other role
      # in the trigger request's session env). They live here, not on the Rig
      # runtime, so each session carries only its own credential.
      # The operator is no exception: `KIT_TOKEN_OPERATOR` is what
      # `operatorCreateEnv` copies into the operator session's `GITLAB_TOKEN`,
      # so without it here the operator session has no GitLab credential.
      KIT_TOKEN_OPERATOR = variables.KIT_TOKEN_OPERATOR or "";
      KIT_TOKEN_STEWARD = variables.KIT_TOKEN_STEWARD or "";
      KIT_TOKEN_SCAFFOLDER = variables.KIT_TOKEN_SCAFFOLDER or "";
      KIT_TOKEN_PLANNER = variables.KIT_TOKEN_PLANNER or "";
      KIT_TOKEN_DEVELOPER = variables.KIT_TOKEN_DEVELOPER or "";
      KIT_TOKEN_REVIEWER = variables.KIT_TOKEN_REVIEWER or "";
      KIT_TOKEN_TESTER = variables.KIT_TOKEN_TESTER or "";
      KIT_TOKEN_DOCUMENTER = variables.KIT_TOKEN_DOCUMENTER or "";
      KIT_TOKEN_GUARDIAN = variables.KIT_TOKEN_GUARDIAN or "";
      # Relay console. `KIT_CONSOLE_SECRET` encrypts the per-user GitLab tokens
      # the console stores; without it the console refuses sign-in and nothing
      # else is affected.
      KIT_CONSOLE_OAUTH_CLIENT_ID = variables.KIT_CONSOLE_OAUTH_CLIENT_ID or "";
      KIT_CONSOLE_OAUTH_CLIENT_SECRET = variables.KIT_CONSOLE_OAUTH_CLIENT_SECRET or "";
      KIT_CONSOLE_SECRET = variables.KIT_CONSOLE_SECRET or "";
      # Public origin, used for the OAuth redirect and the CSRF origin check.
      # Review apps get their own; the pattern keeps the same image usable on any
      # of them without a redeploy.
      RELAY_PUBLIC_ORIGIN = publicOrigin;
      RELAY_ALLOWED_ORIGINS = "https://kit-relay-rev-*.slopkit.dev";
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
