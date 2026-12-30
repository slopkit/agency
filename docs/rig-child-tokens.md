# Rig child tokens

Agency's sessions on the Rig runtime used to be created and driven with the runtime's administrative token
(`RIG_RUNTIME_TOKEN`), and each role's forge PAT (`KIT_TOKEN_<ROLE>`) travelled in every create request's `env`
or the trigger's `x-kit-session-env` header. With child tokens, each role has its own runtime token
(`RIG_TOKEN_<ROLE>`) whose secret bag on the runtime holds that PAT. The relay and the daily lanes create, read,
resume and prompt a role's sessions with the role's token and send no PAT.

The runtime side is in `slopkit/rig`: the [token secret bags design](https://gitlab.techtailors.net/slopkit/rig/-/blob/main/docs/superpowers/specs/2026-12-19-token-secret-bags-design.md)
(see "What Agency calls") and its ADR. The trigger route takes a child token as `Authorization: Bearer` from the rig
release that has slopkit/rig!152 (the session the trigger creates gets the token's bag).

## Tokens

| Token | Held by | Scopes | Agents | Bag |
|---|---|---|---|---|
| Agency root, label `agency` | The operator, as `RIG_AGENCY_TOKEN` (not deployed) | `session:create`, `acp`, `tokens:mint`, `secrets:write` | every `agency-<role>` | empty |
| One child per role, label `agency/<role>` | Group CI variables `RIG_TOKEN_<ROLE>` (relay and daily lanes) | `session:create`, `acp` | `agency-<role>` only | `GITLAB_TOKEN` (and `GITHUB_TOKEN` on GitHub) = the role's PAT |

Why this shape:

- **One child per role**, not one per client or one for all of Agency: a bag is a set of env names, and every role
  reads its PAT as `GITLAB_TOKEN`, so two roles cannot share a bag. The `agents` claim also limits a leaked token to
  one role's image. Another tenant gets its own root and children; stored tenant connections keep the
  administrative path for now (their env is an allowlist and never sees `RIG_TOKEN_*`).
- **Minted once by the operator, not by Agency at runtime.** A token is shown once, and the relay keeps no state
  across restarts, so a relay that minted its own children would mint new ones on every start. Revoking the old ones
  would stop and archive their sessions; keeping them would pile up live tokens. The children are stored as CI
  variables like the PATs they replace.
- **The root is not deployed.** The relay needs only the children. The root is what writes bags
  (`secrets:write`) and mints children, which is the operator's job: keep it in the operator's password store.

## What uses which token

| Call | With a child token | Why |
|---|---|---|
| Trigger an MR role (`/v1/agents/agency-<role>/webhooks/…`) | Webhook secret plus `Authorization: Bearer <child>` | A created session belongs to the child and gets its bag |
| Create (steward, operator, indexer, daily lanes) | Child | `POST /v1/sessions` admits `session:create` |
| `getByName`, `resume` | Child, then the administrative token for a session the child does not own | A session made before the migration belongs to no child |
| Prompt | Child over the `/v1/acp` WebSocket (`session/prompt`), then the administrative `/v1/sessions/{id}/acp` for a session the child does not own | `POST /v1/sessions/{id}/acp` and `/prompt` are administrative |
| List, delete (wipe on merge, a dead session's recreate, a daily lane's cleanup) | Administrative token | `DELETE` has no child equivalent: `session/close` only stops, and a wiped MR must start cold. A listing that feeds a delete has to see every session |
| The operator session's `session_stop` | A token the relay mints with the administrative one for each operator session (`src/runtime/rig-mint.ts`): label `agency/operator-control/<session>`, 24 hours, no scope, `manages: ["label:agency"]`, forwarded as `KIT_SESSION_CONTROL_TOKEN`. Each wake of a running session uploads a fresh one to `$HOME/uploads/kit/session-control-token`, which `session_stop` reads first; the relay logs each token's id | It lists, reads, stops and deletes Agency's role sessions and nothing else; the administrative token never reaches a session, and Rig refuses a create env holding it |
| A hosted tenant's handler (`KIT_HOSTED=1`, the shared runtime) | The tenant's session token as every `RIG_TOKEN_<ROLE>` (empty bag, so `KIT_RIG_TOKEN_BAG=none` keeps the forge token in the create env), its managing token as `RIG_RUNTIME_TOKEN` (`src/tenants/tenant-runtime-token.ts`; 30 days, renewed with `replaces` 10 days before). Session names carry the tenant (`KIT_SESSION_NAMESPACE`) | The shared runtime's administrative token would make every tenant's sessions the runtime operator's |
| The relay dashboard's session list | Administrative token | It lists every role's sessions |
| A role without `RIG_TOKEN_<ROLE>` | Administrative token and the PAT in `env`, as before | The per-role switch |

The code is `src/runtime/rig-tokens.ts` (names), `src/runtime/role-runtime.ts` (the per-role client),
`src/runtime/acp-prompt.ts` (the WebSocket turn), `relay/env-deps.ts` (`resolveClient` routes each call to its role's
client; `makeTrigger` adds the bearer) and `roleCreateEnv` / `operatorCreateEnv` (no PAT for a role with a child).

## Rollout

Nothing changes until a `RIG_TOKEN_<ROLE>` variable exists. Each step can be stopped and undone.

1. **Upgrade the runtime** to the rig release with slopkit/rig!152. An older runtime ignores the bearer on a
   trigger, so an MR role's session would start with no PAT.
2. **Mint the root** with the administrative token, and keep the output in the password store:

   ```sh
   RIG_RUNTIME_URL=https://rig-runtime.slopkit.dev RIG_RUNTIME_TOKEN=… \
     npm run rig:tokens -- root
   # RIG_AGENCY_TOKEN=rigjwt1.…
   ```

3. **Mint the children**, one role first. The script reads each role's PAT from `KIT_TOKEN_<ROLE>` and refuses a
   role without one:

   ```sh
   RIG_RUNTIME_URL=… RIG_AGENCY_TOKEN=… KIT_TOKEN_REVIEWER=glpat-… \
     npm run rig:tokens -- mint reviewer
   # RIG_TOKEN_REVIEWER=rigjwt1.…
   ```

4. **Store each `RIG_TOKEN_<ROLE>`** as a masked, hidden group variable on `slopkit` (not protected, like the
   `KIT_TOKEN_*` it sits beside, except the operator's, which is protected), so the relay deploy and every enrolled project's daily lanes see it. Redeploy the
   relay (`deploy.nix` forwards each one that is set).
5. **Watch one wake** of that role: the session's creator is the child (`rig token show <id>` lists its secret
   names), the MR note carries the role's identity, and the relay log shows no `x-kit-session-env` PAT for it.
   Then repeat 3–4 for the other roles, naming them (`mint` with no role means every role, and refuses while any of
   them already has a child).
6. **Later**, once no session made before the migration is still wanted, `RIG_RUNTIME_TOKEN` is needed only for
   deletes, the dashboard and the operator's `session_stop`.

7. **Clean up pinned sessions.** A session made before its role's child token keeps its name: a trigger for it
   then answers 403 and a create "name already exists", and the relay logs which one. List them, and delete the
   ones no longer wanted (each delete ends that conversation; the next mention starts the role cold). The runtime
   is shared with the hosted relay, so the script counts an `agency-*` session only when it has no token at all,
   or when its token chain does not end at `agency` or `hosted/*`. Of those it lists only the stuck ones: it asks
   for the session's name with the role's `RIG_TOKEN_<ROLE>`, as the relay would, and lists it on 403 or 404. A role
   without a child token (often the steward and the indexer) makes its sessions with the administrative token, which
   reaches them, so they are spared. Run it with the relay's `RIG_TOKEN_<ROLE>` values; each row says why:

   ```sh
   RIG_RUNTIME_URL=https://rig-runtime.slopkit.dev RIG_RUNTIME_TOKEN=… \
     node scripts/stale-agency-sessions.ts            # id, name, status, tenant, reason
   RIG_RUNTIME_URL=… RIG_RUNTIME_TOKEN=… node scripts/stale-agency-sessions.ts --delete
   ```

**Rollback:** delete the role's `RIG_TOKEN_<ROLE>` variable and redeploy. Sessions the child created stay reachable
with the administrative token. Revoking the child (`rig token revoke <id>`) instead stops and archives its sessions.

## Rotation

- **A PAT** (`kit:ensure-identities --rotate`): write the new value into the child's bag. Running sessions take it
  at their next turn, start or resume.

  ```sh
  RIG_RUNTIME_URL=… RIG_AGENCY_TOKEN=… KIT_TOKEN_REVIEWER=glpat-new… \
    npm run rig:tokens -- sync reviewer
  ```

- **A child token:** `mint <role> --again`, store the new `RIG_TOKEN_<ROLE>`, redeploy, then revoke the old one
  with `rig token revoke <id>` once its sessions are done (revoking stops and archives them).
- **The root:** revoking it revokes every child and stops their sessions; mint a new root and children first.

`npm run rig:tokens -- status` lists each role's child and the secret names in its bag.
