# kit-relay: the acceptor's manifest.
#
# Every ref below is a group CI variable. `or ""` exists so `nix eval` works
# locally and is evaluation-only — CI proves the refs are present before this
# file ships: `kit:assert-secrets` (named red job) and the first script step of
# `deploy` in .gitlab-ci.yml both run scripts/assert-required-env.ts. Adding a
# `variables.<NAME>` here means adding NAME to `GUARD_REQUIRED_REFS`.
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
      # Push builds `variables` from the names this file mentions, so both are
      # always present — as "" when unset — and `or` never falls through. Pick
      # the first non-empty one instead, or the documented fallback is dead and
      # a stale project variable wins over a working group token forever.
      GITLAB_TOKEN =
        let
          relay = variables.RELAY_GITLAB_TOKEN or "";
          group = variables.GITLAB_GROUP_ACCESS_TOKEN or "";
        in
        if relay != "" then relay else group;
      RIG_RUNTIME_URL = "https://rig-runtime.slopkit.dev";
      # Tenant secrets (`bao://tenant/...` references) live in agentix's
      # OpenBao (nix-configs kubenix/services/openbao.nix). The relay logs in
      # with its service account (`default` in `kit-relay`) as role
      # `kit-relay`, which may read `secret/data/tenant/*` and nothing else.
      # Nothing is read until a stored connection names a `bao://` reference,
      # so review apps, whose namespace the role does not bind, start as before.
      BAO_ADDR = "http://openbao.openbao.svc:8200";
      BAO_K8S_ROLE = "kit-relay";
      RIG_RUNTIME_TOKEN = variables.RIG_RUNTIME_TOKEN;
      # Inbound webhook auth. Must match the token registered on every project
      # hook (ensure-webhook / defaultEnsureWebhook). The relay fails closed
      # when this is unset.
      KIT_WEBHOOK_TOKEN = variables.KIT_WEBHOOK_TOKEN or "";
      # Flue Postgres DSN, composed for the cluster. The console session table
      # and the silent-wake detector both read it, so it must be reachable from
      # this pod: the group's FLUE_DATABASE_URL points at discworld's
      # kubectl-postgres-tunnel (127.0.0.1), which inside a pod is the pod
      # itself — that is why sign-in failed with ECONNREFUSED. Same composition
      # as slopkit/rig's deploy.nix. Empty when the parts are unset, which turns
      # the detector off rather than fabricating a note.
      # The host is the `postgresql` ClusterIP, as in slopkit/rig's deploy.nix.
      # Not PUSH_POSTGRES_HOST: Push's ci/deploy.sh always exports it, defaulting
      # to the headless `postgresql-hl`, and the 2026-12-12 Postgres 18 migration
      # moved the ClusterIP's selector to the new pod but left `postgresql-hl`
      # with no endpoints. Every read then went ENOTFOUND and the console
      # sessions, event log, silent-wake detector and operator subscriptions lost
      # their store. Go back to PUSH_POSTGRES_HOST once Push exports a live name.
      FLUE_DATABASE_URL =
        let
          user = variables.FLUE_PG_USER or "";
          password = variables.FLUE_PG_PASSWORD or "";
          database = variables.FLUE_PG_DATABASE or "";
          host = "postgresql.postgresql.svc.cluster.local";
        in
        if user == "" || password == "" || database == "" then
          ""
        else
          "postgres://${user}:${password}@${host}:5432/${database}?sslmode=disable";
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
      # KIT_TOKEN_JANITOR is optional until the identity bootstrap creates it.
      # Push rejects an empty app.env value, which would red every review app
      # before the variable exists, so it is merged in only when it is set.
      # The guard still proves it on main before the janitor can open MRs.
      # Relay console. `KIT_CONSOLE_SECRET` encrypts the per-user GitLab tokens
      # the console stores; without it the console refuses sign-in and nothing
      # else is affected.
      KIT_CONSOLE_OAUTH_CLIENT_ID = variables.KIT_CONSOLE_OAUTH_CLIENT_ID or "";
      KIT_CONSOLE_OAUTH_CLIENT_SECRET = variables.KIT_CONSOLE_OAUTH_CLIENT_SECRET or "";
      KIT_CONSOLE_SECRET = variables.KIT_CONSOLE_SECRET or "";
      # Public origin, used for the OAuth redirect and the CSRF origin check.
      # The job sets it: production and a review app each answer on their own
      # host, and Push evaluates this file with nothing but `variables`, so it
      # cannot derive the review URL itself.
      RELAY_PUBLIC_ORIGIN = variables.RELAY_PUBLIC_ORIGIN;
      # The same image may be served from any review app; the handler trusts a
      # forwarded host only when it matches this pattern.
      RELAY_ALLOWED_ORIGINS = "https://kit-relay-rev-*.slopkit.dev";
      # The operator session's model and search keys. The relay forwards them
      # on create (`operatorCreateEnv`), so they live here rather than on the
      # shared Rig runtime. DEEPSEEK_API_KEY is guarded (no model, no session);
      # BRAVE_API_KEY is not, because a missing one only disables web_search.
      DEEPSEEK_API_KEY = variables.DEEPSEEK_API_KEY or "";
      BRAVE_API_KEY = variables.BRAVE_API_KEY or "";
      # Full SHA so integration can wait for this revision (not an old Ready pod).
      RELAY_GIT_COMMIT = variables.CI_COMMIT_SHA;
    }
    // (
      let
        janitor = variables.KIT_TOKEN_JANITOR or "";
      in
      if janitor == "" then { } else { KIT_TOKEN_JANITOR = janitor; }
    )
    // (
      # The quickpage push token, forwarded to every session on create
      # (`quickpageCreateEnv`). Left out when the variable is unset, because
      # Push rejects an empty app.env value; without it a session starts and
      # the quickpage skill says it cannot publish.
      let
        gawkPush = variables.GAWK_PUSH_TOKEN or "";
      in
      if gawkPush == "" then { } else { GAWK_PUSH_TOKEN = gawkPush; }
    )
    // (
      # The relay's daily-role scheduler for its own tenant (`src/scheduler/`):
      # `on` makes it play each project's manual daily CI jobs. A protected
      # CI/CD variable, so only the production deploy carries it and a review
      # app never starts a role. Left out when empty, like the lists below.
      let
        scheduler = variables.KIT_RELAY_SCHEDULER or "";
      in
      if scheduler == "" then { } else { KIT_RELAY_SCHEDULER = scheduler; }
    )
    // (
      # SlopKit feedback (`layers/slopkit-feedback`, `feedbackCreateEnv`): the
      # projects that opted in (`group/project`, comma list, `*` for all) and
      # the Mob API key their sessions post with. Each is left out when empty,
      # because Push rejects an empty app.env value; without both no session
      # gets the key and no role mounts the skill.
      let
        feedbackProjects = variables.KIT_FEEDBACK_PROJECTS or "";
        mobKey = variables.MOB_API_KEY or "";
      in
      (if feedbackProjects == "" then { } else { KIT_FEEDBACK_PROJECTS = feedbackProjects; })
      // (if mobKey == "" then { } else { MOB_API_KEY = mobKey; })
    )
    // (
      # Groups whose new sessions use rig's memory layer
      # (`memoryBackendFromEnv`): a comma list, `*` for every group. Unset, every
      # session keeps agency's built-in memory. Left out when empty, because
      # Push rejects an empty app.env value.
      let
        layerGroups = variables.KIT_MEMORY_LAYER_GROUPS or "";
      in
      if layerGroups == "" then { } else { KIT_MEMORY_LAYER_GROUPS = layerGroups; }
    )
    // (
      # Projects (`group/project`, comma list) whose new sessions on the layer
      # run mem's tiered system (`memoryBackendCreateEnv`). Unset, every layer
      # session stays on the flat wiki. Left out when empty, like the groups.
      let
        tieredProjects = variables.KIT_MEMORY_TIERED_PROJECTS or "";
      in
      if tieredProjects == "" then { } else { KIT_MEMORY_TIERED_PROJECTS = tieredProjects; }
    )
    // (
      # Projects (`group/project`, comma list) whose indexer sessions enforce
      # their page checks (`indexerCreateEnv`). Unset, every project is in dry
      # run: a failing check is reported and the page is still written. Left
      # out when empty, like the lists above.
      let
        indexerEnforced = variables.KIT_INDEXER_ENFORCED_PROJECTS or "";
      in
      if indexerEnforced == "" then { } else { KIT_INDEXER_ENFORCED_PROJECTS = indexerEnforced; }
    )
    // (
      # The rig token the memory layer's `ask` creates and prompts the shared
      # memory-ask session with (`memoryAskCreateEnv`), minted with
      # `rig token mint --label memory-ask --scope session:create --scope acp
      # --agent memory-ask` and the model key put in its bag. Unset, `ask`
      # answers that it is not configured. Left out when empty, like the groups.
      let
        askToken = variables.MEM_ASK_TOKEN or "";
      in
      if askToken == "" then { } else { MEM_ASK_TOKEN = askToken; }
    )
    // (
      # The rig token a session's `ask` tool reaches the shared oracles with
      # (`askCreateEnv`), minted with `rig token mint --label ask --scope
      # session:create --scope acp --agent oracle` and ANTHROPIC_API_KEY put in
      # its bag. A session can read that key. Unset, no session has the tool.
      # Left out when empty, like the groups.
      let
        token = variables.SMARTASS_TOKEN or "";
      in
      if token == "" then { } else { SMARTASS_TOKEN = token; }
    )
    // (
      # Rig child tokens, one per role (`src/runtime/rig-tokens.ts`), minted
      # under Agency's root token by `scripts/rig-child-tokens.ts` with the
      # role's PAT in the bag. A role whose token is set creates, reads and
      # prompts its sessions with it and sends no PAT; a role without one keeps
      # RIG_RUNTIME_TOKEN and the PAT in `env`. Not guarded: absence is the
      # rollback. Each is left out when empty, because Push rejects an empty
      # app.env value.
      # Spelled out, not built from a list: Push supplies only the variables
      # this file names literally.
      let
        tokens = {
          RIG_TOKEN_SCAFFOLDER = variables.RIG_TOKEN_SCAFFOLDER or "";
          RIG_TOKEN_PLANNER = variables.RIG_TOKEN_PLANNER or "";
          RIG_TOKEN_DEVELOPER = variables.RIG_TOKEN_DEVELOPER or "";
          RIG_TOKEN_REVIEWER = variables.RIG_TOKEN_REVIEWER or "";
          RIG_TOKEN_TESTER = variables.RIG_TOKEN_TESTER or "";
          RIG_TOKEN_DOCUMENTER = variables.RIG_TOKEN_DOCUMENTER or "";
          RIG_TOKEN_GUARDIAN = variables.RIG_TOKEN_GUARDIAN or "";
          RIG_TOKEN_JANITOR = variables.RIG_TOKEN_JANITOR or "";
          RIG_TOKEN_STEWARD = variables.RIG_TOKEN_STEWARD or "";
          RIG_TOKEN_OPERATOR = variables.RIG_TOKEN_OPERATOR or "";
          RIG_TOKEN_INDEXER = variables.RIG_TOKEN_INDEXER or "";
        };
      in
      builtins.removeAttrs tokens (
        builtins.filter (name: tokens.${name} == "") (builtins.attrNames tokens)
      )
    );

    resources = {
      cpu = "500m";
      memory = "384Mi";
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
