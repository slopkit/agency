import { DEFAULT_GITLAB_HOST } from "../gitlab/env.ts";
import { memoryBackendCreateEnv } from "../memory/backend.ts";
import { memoryAskCreateEnv } from "./memory-ask-env.ts";
import { relayDsnForSession } from "../tenants/hosted.ts";
import { quickpageCreateEnv } from "./quickpage-env.ts";
import { roleRigToken, roleTokenInBag } from "./rig-tokens.ts";

/**
 * Create-time env for an operator conversation session.
 *
 * The caller (the operator entry point, or a hand-started session) holds the
 * operator's per-role PAT, the memory group, and the transcripts DSN, so it
 * forwards them on session create instead of relying on the shared Rig runtime
 * env (which maps `KIT_TOKEN_<ROLE>` only when the var is present there, which
 * it is not for the operator):
 *   - `KIT_TOKEN_OPERATOR` → `GITLAB_TOKEN` — the operator PAT. Without it
 *     every tool that needs GitLab fails with "No GitLab token". Not forwarded
 *     when `RIG_TOKEN_OPERATOR` is set: the session then gets it from that
 *     child token's secret bag (`rig-tokens.ts`).
 *   - `KIT_MEMORY_GROUP` — the owning group of the kit-memory wiki, derived from
 *     `KIT_MEMORY_GROUP` or the CI job's `CI_PROJECT_NAMESPACE`. Rig sessions do
 *     not inherit the CI job env, so `memory_*` tools have no wiki target
 *     without it.
 *   - `KIT_MEMORY_BACKEND` — `layer` for a group in `KIT_MEMORY_LAYER_GROUPS`.
 *     The session's mem service (rig `memory-services`) then serves the flat
 *     wiki and the `memory-*` adapters call it. Never
 *     `KIT_MEMORY_SYSTEM=tiered`, whatever the project (`FLAT_WIKI_ROLES`).
 *   - `MEM_ASK_TOKEN` / `MEM_ASK_RUNTIME_URL` — on the layer backend only, for
 *     `memory-ask` (`memoryAskCreateEnv`).
 *   - `FLUE_DATABASE_URL` — the transcripts DSN, so transcripts work without a
 *     kubectl tunnel. It must not be declared in the operator-kit layer
 *     (`flake.nix` asserts the operator-kit secretspec has no
 *     `FLUE_DATABASE_URL`: the operator composes no flue layer); it travels
 *     only in this create `env` payload.
 *   - `GITLAB_HOST` — the agency-owned instance, so the session's resolvers do
 *     not fall back to a `CI_API_V4_URL` inherited from the runtime.
 *   - `RIG_RUNTIME_URL` / `KIT_SESSION_CONTROL_TOKEN` — the Rig supervisor
 *     base URL and a token the caller minted for this session
 *     (`mintOperatorControlToken`, passed as `opts.controlToken`), forwarded as
 *     a pair for `session_stop` (`session-control.ts`). The token manages
 *     Agency's role sessions (lists, reads, stops, deletes them) and nothing
 *     else. The administrative `RIG_RUNTIME_TOKEN` is never forwarded: the
 *     operator reads untrusted MR text, so whatever its env holds a prompt
 *     injection can print, and the runtime refuses a create env holding it.
 *   - `DEEPSEEK_API_KEY` — the model key. Rig sessions do not inherit the
 *     runtime's env, so without it the operator's first model call fails.
 *     `BRAVE_API_KEY` is the same for `web_search`, and `ANTHROPIC_API_KEY` /
 *     `OPENAI_API_KEY` ride along when the human configured another provider.
 *   - Never the inbound webhook secret (`KIT_WEBHOOK_TOKEN` /
 *     `GITLAB_WEBHOOK_TOKEN`): with it a session could forge webhooks, and the
 *     runtime refuses it. Project hooks are reconciled by the relay's CI
 *     (`scripts/reconcile-project-hooks.ts`), not from a session.
 *   - `KIT_OPERATOR_REPO_URL` — the chat-stack clone a started session owns.
 *   - `GAWK_PUSH_TOKEN` (and `QUICKPAGE_URL` when overridden) — the quickpage
 *     push token, through `quickpageCreateEnv`. Optional and not audited: a
 *     missing one only means the session cannot publish a page.
 *
 * `operatorEnvAudit` reports which of those are present, by name only, so the
 * dashboard can warn before a start produces a session that cannot work.
 *
 * Returns undefined when nothing is available, so callers omit `env`.
 */

/**
 * Default clone URL for the operator's conversation workdir.
 *
 * The session workdir is a scratch clone of `slopkit/chat-stack` (not
 * `slopkit/agency`, not a single target project): the operator works out of
 * chat-stack and clones another project lazily when it decides to work there.
 * The entry point reads `KIT_OPERATOR_REPO_URL || OPERATOR_REPO_URL_DEFAULT`,
 * matching the per-role env-knob convention (`KIT_GUARDIAN_REPO_URL`,
 * `KIT_AGENCY_REPO_URL`). This constant is the single home for the literal.
 */
export const OPERATOR_REPO_URL_DEFAULT =
  "https://gitlab.techtailors.net/slopkit/chat-stack.git";

/** Operator agent image; the image name is shared by the relay and the CLI. */
export const OPERATOR_AGENT = "repo.slopkit.dev/agency-operator:latest";

/**
 * The forward rule for one name: trimmed when set, `undefined` when empty or
 * whitespace. Every forward below and `operatorEnvAudit` go through it, so a
 * name cannot be forwarded without being reported (or the other way round).
 */
function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = (value ?? "").trim();
  return trimmed || undefined;
}

/**
 * The secret and wiring names the operator session needs to talk to its model
 * and to GitLab. Eight entries: the runtime pair counts once, because half a
 * pair is the same as none (the caller mints the session's control token from
 * `RIG_RUNTIME_TOKEN`, which the session itself never gets).
 */
export function operatorEnvAudit(
  env: NodeJS.ProcessEnv = process.env,
): Array<{ name: string; present: boolean }> {
  // Both or neither: the relay mints the session's control token from this
  // pair, and half a pair mints nothing, so it is absent.
  const pair = !!nonEmpty(env.RIG_RUNTIME_URL) && !!nonEmpty(env.RIG_RUNTIME_TOKEN);
  return [
    {
      name: "GITLAB_TOKEN",
      present: !!nonEmpty(env.KIT_TOKEN_OPERATOR) || !!roleRigToken("operator", env),
    },
    { name: "KIT_MEMORY_GROUP", present: !!memoryGroupOf(env) },
    { name: "FLUE_DATABASE_URL", present: !!nonEmpty(env.FLUE_DATABASE_URL) },
    { name: "RIG_RUNTIME_URL+RIG_RUNTIME_TOKEN", present: pair },
    { name: "DEEPSEEK_API_KEY", present: !!nonEmpty(env.DEEPSEEK_API_KEY) },
    { name: "BRAVE_API_KEY", present: !!nonEmpty(env.BRAVE_API_KEY) },
    { name: "KIT_OPERATOR_REPO_URL", present: !!nonEmpty(env.KIT_OPERATOR_REPO_URL) },
    { name: "ANTHROPIC_API_KEY+OPENAI_API_KEY", present: !!anthropicOrOpenai(env) },
  ];
}

function memoryGroupOf(env: NodeJS.ProcessEnv): string | undefined {
  return nonEmpty(env.KIT_MEMORY_GROUP) ?? nonEmpty(env.CI_PROJECT_NAMESPACE);
}

function anthropicOrOpenai(
  env: NodeJS.ProcessEnv,
): { anthropic?: string; openai?: string } | undefined {
  const anthropic = nonEmpty(env.ANTHROPIC_API_KEY);
  const openai = nonEmpty(env.OPENAI_API_KEY);
  if (!anthropic && !openai) return undefined;
  return {
    ...(anthropic ? { anthropic } : {}),
    ...(openai ? { openai } : {}),
  };
}

export function operatorCreateEnv(
  env: NodeJS.ProcessEnv = process.env,
  opts: { ownerSession?: string; controlToken?: string } = {},
): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  // Each forward below is one input to one output, through the same predicate
  // `operatorEnvAudit` reports on.
  // With a child token the PAT is in its bag, not in this payload.
  const bagged = roleTokenInBag("operator", env);
  const roleToken = nonEmpty(env.KIT_TOKEN_OPERATOR);
  if (roleToken && !bagged) out.GITLAB_TOKEN = roleToken;
  const memoryGroup = memoryGroupOf(env);
  if (memoryGroup) out.KIT_MEMORY_GROUP = memoryGroup;
  const dsn = relayDsnForSession(env, nonEmpty(env.FLUE_DATABASE_URL));
  if (dsn) out.FLUE_DATABASE_URL = dsn;
  // Both or neither: one alone would create a session whose `session_stop`
  // still cannot reach the runtime. Omitting the pair keeps the "not
  // configured" path. The token is the caller's minted control token, never
  // the administrative one.
  const runtimeUrl = nonEmpty(env.RIG_RUNTIME_URL);
  const controlToken = nonEmpty(opts.controlToken);
  if (runtimeUrl && controlToken) {
    out.RIG_RUNTIME_URL = runtimeUrl;
    out.KIT_SESSION_CONTROL_TOKEN = controlToken;
  }
  // The operator talks to its model and searches the web from its own session,
  // so it carries this key rather than the shared Rig runtime. No legacy-name
  // fallback: one input, one output.
  const deepseek = nonEmpty(env.DEEPSEEK_API_KEY);
  if (deepseek) out.DEEPSEEK_API_KEY = deepseek;
  const brave = nonEmpty(env.BRAVE_API_KEY);
  if (brave) out.BRAVE_API_KEY = brave;
  const repoUrl = nonEmpty(env.KIT_OPERATOR_REPO_URL);
  if (repoUrl) out.KIT_OPERATOR_REPO_URL = repoUrl;
  const other = anthropicOrOpenai(env);
  if (other?.anthropic) out.ANTHROPIC_API_KEY = other.anthropic;
  if (other?.openai) out.OPENAI_API_KEY = other.openai;
  Object.assign(out, quickpageCreateEnv(env));
  // The subscription tools read `ownerSession` from `KIT_SESSION_NAME` so a tool
  // call can never name another session. Forwarded only when the caller (M2's
  // entry point) supplies it; on its own it is not enough to be useful.
  const ownerSession = (opts.ownerSession || "").trim();
  if (ownerSession) out.KIT_SESSION_NAME = ownerSession;
  // A hosted tenant's names carry its namespace on the runtime; `session_stop`
  // takes it off again (`session-namespace.ts`).
  const namespace = nonEmpty(env.KIT_SESSION_NAMESPACE);
  if (namespace) out.KIT_SESSION_NAMESPACE = namespace;
  // The session name alone is not enough to be useful, so it does not count
  // toward "there is something to forward".
  const substantive = Object.keys(out).filter(
    (k) => k !== "KIT_SESSION_NAME" && k !== "KIT_SESSION_NAMESPACE",
  );
  if (substantive.length === 0 && !bagged) return undefined;
  // After the "anything to forward" check: the backend alone makes no session.
  // The operator is a flat-wiki role. On the layer backend its mem service
  // serves the flat wiki, and `ask` gets the shared ask token and runtime.
  const memoryEnv = memoryBackendCreateEnv(env, { role: "operator" });
  Object.assign(out, memoryEnv, memoryAskCreateEnv(memoryEnv, env));
  out.GITLAB_HOST = (env.GITLAB_HOST || DEFAULT_GITLAB_HOST).trim();
  if (env.KIT_IDENTITY_MODE?.trim()) {
    out.KIT_IDENTITY_MODE = env.KIT_IDENTITY_MODE.trim();
  }
  return out;
}
