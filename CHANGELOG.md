# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- Git in a role's shell has an author, `bot-<role>`, so `git merge` and a local commit work without `-c user.name=…`. Roles used to make a name up, or failed with "Please tell me who you are".
- The Pile developer's image has Hunt (`hunt`, node and bun), as the tester's does, so it can run a product's end-to-end tests before it hands over. With a Rig of 2027-01-02 or later, both may open `localhost` in the browser.
- In SlopKit Pile, a role keeps its Outcome to three sentences and says each thing once: doubts go into `open`, and plans and findings into files (`plan.md`, `review.md`, `findings.md`) that the next Stage gets. Needs a Pile whose `finish_stage` takes `open`. The workflow changed: run `scripts/pile-install.sh` again.
- In SlopKit Pile, a role shows a result with many parts on one drawn page (`show_ui`) before it ends its Stage: three or more pictures, how several things came out, or numbers to compare. The tester puts what does not work at the top and the pictures of a criterion side by side. Everything else stays words.
- Every role can read a shared cache of compiled Rust code: each image, the operator's and those for Pile included, composes the new `layers/rust-cache`, which hands it the optional secret `MBX_CACHE_TOKEN`. The runtime, or in Pile the token that starts the session, holds the value; hosted tenants get none. See [docs/pile.md](docs/pile.md).
- Agency brings the cards of its tools (`mr_comment`, `mr_open_draft`, `git_push_branch` and seven more) to Rig's session page itself, from `src/chat/cards.tsx`. They were part of `@slopkit/chat` before and look the same. Needs a Rig with `chatModules`.
- Agency's roles can work in SlopKit Pile, a server where people and agents take work through the Stages of a Workflow. `scripts/pile-install.sh` makes the planner, developer, reviewer, tester and documenter in an Organisation and saves the workflow `agency`; each role's own image, `agency-pile-<role>`, runs it on Rig with Pile's own tools, without a relay, labels or a forge token. See [docs/pile.md](docs/pile.md).
- In SlopKit Pile, Agency's roles read why a Check failed before its output, run a Check again only when the code is not at fault, and do not wait for Checks inside a Turn. Their images have the program `pile` for the shell. The workflow is `.pile/agency.ts` now, because Pile reads Workflows in TypeScript: run `scripts/pile-install.sh` again. Conflicts and failed Checks go back to Build, so the Stage skill `stage-land` is gone, and a review sends work back without naming a Stage, which Pile no longer takes.
- The tester posts recordings. `mr_comment` `images` takes `.mp4` and `.webm`, which play inline on GitLab, and terminal `.cast` files, which become a link, beside screenshots; the section is headed by what it holds. When a merge request changes a UI flow, the tester adds a short recording of it made with `agent-browser record`, and it now attaches screenshots every time a Scenario opened a browser, refactors included.
- `mr_restart_job` lets a role restart a failed CI job of its own merge request, and the shared instructions tell every role to do that before it asks a person. A job may be restarted twice per commit, counted over every role and session from marked notes on the merge request; after that the tool refuses and names `mr_ask_human`. It also refuses a job that did not fail, a job outside the merge request's latest pipeline and a deploy to production. On GitHub it answers that restarts are not supported yet.
- An indexer session's write of a project page runs that page's `verify:` checks in the project's checkout before the page reaches the wiki. A failing check refuses the write on a project named in `KIT_INDEXER_ENFORCED_PROJECTS` (a comma list of `group/project`), naming the line and what the check observed; every other project is in dry run and writes the page while reporting each check's outcome. A `verify:` line outside the catalog is refused in either state.
- The indexer's map run writes its project's row in the shared wiki's project registry (`shared/projects/index.md`), so a plain read of that table leads to the project's page; the row's summary comes from the page and untouched rows keep their text. `npm run indexer:registry-backfill -- --apply` registers the project pages that already exist, naming pages the forge no longer knows or cannot resolve; without `--apply` it only reports.
- GitHub repositories get onto the lane without a CI template. See the relay README, *GitHub connections*.
  - The relay creates the `kit`, `status` and `human` labels on a repository the first time an event shows it enrolled (`.slopkit/config.ts` or `.mjs` on the default branch), and again every six hours. A push to the default branch checks at once, so adding the config enrols the repository on that push. It does this for every connection without `agentic.yml`: GitHub, and stored GitLab connections.
  - `/agency scaffolder`, `/agency planner` or `/agency developer` on an issue opens a draft pull request for it: a spec at `status:draft`, or a task at `status:draft` or `status:ready`. The plan file carries the issue's text and `mr_iid`, and the pull request wakes the role. A second summon links the open pull request; another role gets a note saying where to summon it.
  - Summoning the scaffolder, planner or developer on a GitHub pull request with no status label puts it on the lane at that role's step first, so the role's own status moves work.

- Every Flue role can call `mcp__ask__ask` (`corpus`, `question`) to learn how mem, pot or rig works: a shared session of rig's `oracle` agent that has read their docs and `--help` answers (`rig/layers/ask` in slopkit/smartass). It works on either memory backend. Set the masked, protected variable `SMARTASS_TOKEN` on this project to turn it on; without it no session has the tool. A session that holds the token can read the model key in its bag, so use one with a spending limit. The operator and hosted tenants do not get it.

- GitHub organisations get agent memory: the private repo `<org>/agency-memory`, with the same layout and `memory_*` tools as GitLab's `kit-memory`. `npm run memory:init -- <org>` creates it with your own `gh` sign-in, because the App has no permission to create repositories, and shares it with the App when the App covers selected repositories only. The relay turns memory on for an org's sessions once the App can read the repo. See the relay README, *GitHub connections*.

- A task whose plan header lists an unmerged blocker stays at draft. The header key `blocked_by` takes a flat comma list of merge request numbers on one line (`blocked_by: 442,443`); when any listed blocker is open, closed without merging or unreadable, or the list or task plan cannot be read, an agent's move from `status::draft` to `status::ready` keeps the task at draft and posts one comment naming each unmerged blocker and its state. No person is asked, a retry with the same blockers and states posts no second comment, and a person's console approval skips the check.

- A task waiting at `status::draft` for its blockers wakes its planner when the last of them merges. On a merge the relay scans the project's open draft task merge requests, reads each plan's `blocked_by` header from the merge request's own files and head, and wakes the planner of a task whose listed blockers have all merged, with a message naming the merged blocker. A remaining blocker that is open, closed without merging or unreadable leaves the task waiting, and a failed scan is logged without failing the merge.

- A blocker that closes without merging wakes the planner of a waiting `status::draft` task whose plan's `blocked_by` header lists it, naming the closed merge request and asking the planner to re-evaluate the order; another listed blocker still open, closed or unreadable does not suppress the wake. A close with no dependent task keeps the wipe alone, a failed scan is logged without failing the close, and a close event that reports a merge sends no close wake.

### Fixed

- A relay deploy no longer loses the wakes it already answered. A stopping relay answers new hooks and re-drive requests `503`, so they are delivered again to the new pod, waits up to 300 s for the dispatches in flight, and then exits; the relay pods' grace period is 330 s. With a database, each wake is recorded before its dispatch, and six minutes after it starts a relay sends once, through the ordinary preflight, every wake another relay process took in the last day and never finished. See the relay README, *When the relay restarts*.
- The nightly `stalled-merges` report covers every enrolled project, not only `slopkit/agency`, with a tracker issue, ledger and re-drive cap for each (`--all-enrolled`). A wake lost in another project had nothing to find it. A project the report cannot read is named, the rest still run, and the job ends red with `projects=… failed=…`.
- `devenv shell` starts in projects that use `secretspec`. It stopped with "No provider backend configured", and roles looked for a way around it or skipped the project's checks. A role's sandbox now takes such secrets from its environment.
- `glab` in a role's shell talks to the session's own GitLab. Without `GITLAB_HOST` it went to gitlab.com and sent the role's token along.
- The tester, planner, scaffolder and guardian clone the full history too, as the other roles do. `git diff origin/main...HEAD` failed at the start of nearly every tester session.
- A nightly report no longer loses the night's run to one slow GitLab read. A read that times out or answers `429`, `502`, `503` or `504` is tried up to three times, about 2 seconds and then about 8 seconds apart, printing a `gitlab read retry:` line for each; a read recovered that way lets `stalled-merges`, `default-branch`, `webhook-deliveries` or `identity-roster` finish. A read that still fails names the call, the attempts and the last answer where that read already ends the job. Writes and the reads of the relay, console and agent tools are still tried once, and after one read of a run has used its three attempts the rest of that run's reads are tried once too.
- A failed pipeline whose jobs all passed is no longer treated as a CI failure. A reviewer or tester verdict posted as a commit status turns a green merge request pipeline `failed`; the relay no longer wakes an agent to fix it nor counts it toward the three-failure escalation, `mr_merge` accepts it, and the nightly `default-branch` report skips it when naming `last-red`. A pipeline with a failed job, or whose job list cannot be read, keeps its failed reading.
- `git_push_branch` keeps a merge of the target branch. It pushed the merged files as an ordinary commit, so the merge request went on showing a conflict that was already resolved. A merge that conflicts in a file the push does not name is refused with the file's name.
- A role's shell command returns when the command ends. Starting a server in the background could leave a subshell holding the output, and the role then waited for it without end.
- Reading or writing agent memory with a token no longer deletes `~/.git-credentials`. On a person's own machine that file is theirs, and the memory code never wrote it.
- Agent memory is created in the configured GitLab group only. When the token could not see that group, the first group a search found got the memory project instead; now the call fails and names the group.
- A plan or spec title with a colon and quotes, such as `Fix: the "x" path`, stays as it is through sync. Each round trip put another backslash before every quote.
- The nightly re-drive leaves a merge request alone when its newest refused event waits on a person. An older refused event for the same role was driven instead.
- The daily documentation sweep fails when it cannot read the commits of the default branch, instead of reporting that nothing is missing.
- `scripts/wait-ci.sh` lists every job of a pipeline and saves its log. It read the first 20 only, so a failed job after those was not named.
- A merge no longer drops the image publish of the merge before it. A push to `main` cancelled the running `main` pipeline, and when it changed no image inputs itself, nothing published the images of the cancelled one until the next image change. A push to `main` now lets earlier pipelines finish, and an older pipeline that publishes last writes its commit tag only, so `latest` stays at the newest commit.
- A push that changes a plan or spec file no longer copies the whole file into the merge request description. It updates the title only.
- A green pipeline on a deploy-approved merge request wakes the role that may merge it: the janitor on a `kit::refactor`, the guardian on its `kit::spec` + `kit::protector` spec. The relay woke the developer for both; on a refactor `mr_merge` refuses the developer, so that session was wasted, and the merge request waited for a person when the janitor had already stopped.
- The tester's Hunt runs reach the hosted service. Its shell now has `HUNT_TOKEN` and `HUNT_SDK`: the session already held both, but Flue's shell passes on only the variables it is told to, so every `hunt upload` was skipped as "`HUNT_TOKEN` is not set". No other role's shell gets them.
- A role wake that meets a runtime rollout is no longer lost. The relay gave up on a `503` after 25 seconds, while a rollout takes one to two minutes, and the merge request then waited until a person mentioned the role. It now sends the wake again for 3 to 7 minutes and posts "Dispatch to `<role>` failed" only when every try failed, or when the relay itself has to stop during the wait. A forge read that times out before the wake is tried again too.
- The relay's "Dispatch to `<role>` failed" note no longer keeps that role from its next wake. It is posted as the role itself, so the loop guard read it as the role's own work and skipped wakes no person had caused.
- `mr_set_status` no longer takes back a status another role has set since. When a runtime rollout cut a session off during the call, the session ran it again afterwards from the status it remembered, and a merge request the reviewer had just moved to `status::deploy-approved` fell back to `status::documented` and stopped. The call now writes nothing in that case and answers with the current status.
- A project another namespace shares into a group no longer reds the nightly `kit:refresh-webhooks` sweep or counts as `unread` in the `webhook-deliveries` report. Both jobs list the group's own projects only; any shared row a listing still returns is named in a skip line and counted as `shared=`, and a 403 on a project inside the group's tree still fails the sweep and is still named.
- The developer's and tester's shell has `OPENROUTER_API_KEY`, so they can record the demo runs a task asks for on free OpenRouter models. Their sessions already held the key, but Flue's shell passes on only the variables it is told to, so `rig run <name>-demo` found none and the role stopped to ask a person for it. No other role's shell gets it, and roles still run on the model they ran on before.
- A model-provider refusal is handled as a provider or session fault instead of a
  silent wake. When a silent wake's retry prompt is refused because the provider is
  not configured or the session lost its filesystem, the relay replaces that session
  once with a fresh one and re-wakes it, starting the next silence window at the
  replacement; an insufficient-balance refusal deletes nothing and posts `provider
  refused: insufficient balance` on the MR. A `steward-review` watch whose recovery
  prompt is refused with the same answers stops on that poll and fails with the
  provider's line instead of polling out its window and exiting 0.
- A `protector-check` stopped by a GitLab 502 or 503 runs again by itself. The
  included `protector:check` retried runner and scheduler failures only, so a
  pinned clone or fetch that exited 2 or 128 on a 5xx red the gate until a
  person pressed Retry. The local `protector-check` now takes the component
  job by `!reference` with `retry: {max: 2, exit_codes: [2, 128]}`, and the
  included job is turned off. A policy finding exits 1 and still reds the first run.
- A red `kit-publish-dry-run` no longer tells readers to create an agent
  directory that is there. `rig` maps every failed evaluation of the role's
  catalog attribute to its missing-agent advice, so five pipelines red on 13
  December pointed at a directory every checkout had. The dry run now prints
  the role directory and catalog attribute it built, and when the advice
  appears beside an existing directory it prints the evaluator's own error
  instead. An absent directory, a budget trip, or an evaluator that cannot
  answer keeps the build's output unchanged, and the run still exits with the
  build's own status.
- A role session's memory digest is frozen in its instructions once it is first posted. A digest whose indexes change later reaches the model only as an appended `<memory>` message. Re-rendering the new digest into the instructions used to make DeepSeek read the whole conversation again uncached. That happened every time any role wrote a note on the tiered system, and every time the checkout changed on the built-in one. The instructions also no longer carry the session round, which changed at every wake.
- The tester is no longer woken by the `status::testing` it sets as its own turn starts. That label used to queue a second prompt into the session that was already testing. A person who sets `status::testing` still wakes the tester.
- Role sessions compact their conversation before it reaches 300,000 tokens. `deepseek-v4-flash` took its 1,000,000-token window from rig's model table, so Flue almost never compacted, and since every tool call resends the whole conversation, sessions grew to 150,000–385,000 tokens per call: about 2,700 calls used 354M tokens in five hours. The agency layer now sets `contextWindow = 300000` on the model.
- The planner, developer, reviewer and janitor mount the `domain-modeling` and `tdd` skills, which `quality-bar` hands the glossary and test writing to. The planner and reviewer lacked `tdd`; the developer, reviewer and janitor lacked `domain-modeling`. `quality-bar` now names `refactoring` as the janitor's skill.
- The reviewer could not read the skills its own skills send it to. `write-tech-pr-comment` and `write-tech-commit-message` open with "Read write-tech-core first", and `reviewing` checks descriptions against `write-tech-pr-description`, but the reviewer mounted neither, so each wake ended with `Packaged skill file not found`. The other writing roles had the same gap for `write-tech-core`. Every role now mounts the skills its skills name, and a link to a sibling skill reaches the model as the skill's name.
- The reviewer, developer and documenter clone the full history. On rig's `--depth 1` clone of the source branch there was no target branch and no merge base, so the reviewer's `git diff HEAD~1` failed and it read the whole tree as the change. The prompt's context names both branches, and every role fetches and fast-forwards its checkout at the start of a wake, which a re-run had skipped and so reviewed the commit it saw last.
- A GitHub session no longer mounts the GitLab wiki's `memory_*` tools, which failed on every wake with `resolve namespace slopkit: 404`. Until its org has a memory repo (above), its instructions say there is no group memory yet.
- When a task opened from an issue (`plan/issue-<n>`, or `spec/issue-<n>` retyped to `kit::task`) merges, the relay closes that issue with a note naming the merged change. Push sync replaces the change's description with the plan, so no `Closes #<n>` survived for the forge to act on and the issue stayed open. A merged spec leaves its issue open for the tasks its split creates.
- The relay no longer wakes a role for the `status::in-progress` it set itself. The developer (and the janitor on a refactor) writes it as its turn starts, and the relay answered with a second prompt to the same session while it worked. A person who sets it still wakes the role.
- On GitHub, the relay mints the next App installation token once less than 40 minutes of the current one are left, not 5. Each agent turn is given the token current when it starts, so a turn that started near the end of a token's hour met `401 Bad credentials` before it finished.
- GitHub sends one delivery per label, so a status change (the old label off, the new one on) woke the next role twice. The relay now reads the labels once the deliveries settle and wakes once per state.
- A GitHub pull request opened with labels woke its role twice: once for the `opened` delivery and once for the first `labeled` one. The open now goes through the same label-wake gate.
- Agents' notes on GitHub spell labels as GitHub shows them (`status:approved`, not `status::approved`), and a mirrored title's `Draft:` prefix no longer lands in a pull request's title.
- A merge or close no longer starts a session to find out about it. The merge wipes the merge request's sessions, so a wake sent shortly before looked silent, and the relay sent it again about two minutes later: a new session read everything, reported "already merged" and stayed, or "Dispatch to `<role>` failed" landed on the merged change. The relay now reads the merge request first and stops there. A mention on an already merged or closed one is still sent again.
- `test-integration-main` waits for GitLab to report the branch it just pushed before creating the merge request. GitLab's cached branch list served `400 source_branch does not exist` for a branch that existed and reddened `main` eight times since 19 December: the old retry gave up after 20 to 57 seconds while the branch appeared 5.5 to 24 seconds later. A branch that never appears still fails the job at the deadline, naming the branch, the project and GitLab's last answer; any lookup error other than not-found fails at once.

### Security

- `kit:ensure-identities` writes `KIT_TOKEN_OPERATOR` as a protected variable.
  The operator owns the group, and only jobs on the default branch need its token.
- The CI template (`agentic.yml`) no longer puts `GITLAB_TOKEN` in the address
  it installs agency from. It showed in the process list of shared shell
  runners, and npm wrote it into the cached `node_modules/.package-lock.json`.
  git now reads it from the job's environment.
- The operator session no longer holds the runtime's administrative token or the inbound webhook secret. It reads untrusted MR text, so a prompt injection could print either. The relay mints it a token for `session_stop` alone: no scope, and it manages (lists, reads, stops, deletes) Agency's role sessions only, as `KIT_SESSION_CONTROL_TOKEN`. Rig now refuses a create env holding either secret with a 400, so deploy this before that Rig.
- On the hosted relay, a tenant's handlers no longer run on the shared runtime's administrative token, which created every tenant's sessions as the runtime's operator: they shared its secrets and could find each other's sessions by name. The relay mints each tenant a session token (`label hosted/<tenant>`; `session:create`, `acp`) for every role and a managing token for list, by-name and delete, once, and keeps them in OpenBao under `tenant/<tenant>/runtime/<runtime>/{session,manage}`. A tenant whose tokens cannot be minted gets no runtime token, and its dispatches fail.
- A trigger whose session name is pinned to another token (a session made before the role's child token) answers 403. The relay neither deletes nor retries it; it logs the name and the cleanup. `node scripts/stale-agency-sessions.ts` lists the Agency sessions no live Agency token reaches, and `--delete` deletes them.
- Hosted role sessions get their forge token again. Every hosted role runs on its tenant's session token, which has an empty bag, but the create env dropped `GITHUB_TOKEN`/`GITLAB_TOKEN` for any role with a `RIG_TOKEN_<ROLE>`. The hosted env now sets `KIT_RIG_TOKEN_BAG=none`, and the token is dropped only when the child token's bag holds it.
- The operator's control token lives 24 hours instead of 90 days, is minted per operator session (label `agency/operator-control/<session>`, id logged), and a fresh one is uploaded into a running session on each wake (`$HOME/uploads/kit/session-control-token`), so a token read out of a session stops working within a day.
- Hosted tenant ids are the GitHub account's numeric id (`gh-<id>`), so a renamed or re-registered login cannot take over another account's tenant. The waitlist and the invite list keep the account id (`account_id`).
- Hosted tenant runtime tokens expire after 30 days and are renewed with `replaces` 10 days before, so their sessions move to the new token. They are stored as JSON with their id and expiry; a bare token from before is renewed on first use.
- Hosted session names carry their tenant (`<tenant>.agency-…`, `KIT_SESSION_NAMESPACE`), so two tenants' MR and conversation sessions never meet on the shared runtime's names.
- `scripts/stale-agency-sessions.ts` no longer counts hosted tenants' sessions on the shared runtime. A session counts only if it has no token, or its token chain does not end at `agency` or `hosted/*`. It lists by default, prints each row's tenant, and deletes only with `--delete`.
- Hosted accounts are decided by numeric GitHub id everywhere, never by login. The console's owner routes checked `hostedTenantByLogin`, which matched the tenant's stored name: after a rename, whoever registered the old login could point the account's tenant at their own runtime and receive its per-repository App tokens. Owners now come from `ownedAccounts` (the user's id and the ids of organizations they administer), routes take `tenantId`, admins are user ids (`KIT_HOSTED_ADMINS=<login>:<id>`; an entry without an id admits nobody), and invites are kept by account id (the console resolves the login when an admin invites; `scripts/tenants.ts invite` takes `--id`). A delivery refreshes the tenant's name. The on-delivery move of `gh-<login>` tenants is gone: run `scripts/migrate-hosted-tenants.ts` before deploying, which maps each tenant through the App's installations, revokes its never-expiring `hosted/gh-<login>` tokens and deletes its OpenBao paths.
- Two relay replicas renewing a tenant token at once no longer hand out a revoked one. Renewal claims the OpenBao path with a check-and-set on its version, mints only when the claim wins and stores with a second check-and-set; the other replica waits for the stored token. The OpenBao policy needs `create` and `update` on `secret/data/tenant/*`.
- A subscription prompt (a GitLab event an operator subscribed to) refreshes the operator's control token first, as a wake does, so an operator kept busy only by its subscriptions keeps a working `session_stop`.
- `scripts/stale-agency-sessions.ts --delete` deleted every tokenless `agency-*` session, including those of roles without a `RIG_TOKEN_<ROLE>`, which the relay makes with the administrative token and still reaches. It now lists only the sessions the role's current token gets 403 or 404 for, and prints why each row is listed or spared.
- The hosted migration could move a tenant to the wrong account. An account that installed the App under another login and later took a renamed owner's login was the only installation with that login, so `scripts/migrate-hosted-tenants.ts` moved the tenant, its runtimes and its own-runtime token to it. A legacy tenant holds nothing id-like, so it now maps by login only when one installation has the login, the installation existed when the tenant was made, the account existed before, the installation is not on the waitlist and no console sign-in shows the login held by another user id; anything else needs `--map`. Each move prints the account's and installation's ids and creation times.
- The migration still auto-mapped when an account admitted under its own login renamed into another's old login after that one renamed away and signed out: every per-tenant check passed. Any sign of a rename in the run (a legacy tenant whose login no installation has, an installation off the waitlist matching no tenant, a `gh-<n>` tenant named `<n>`, which an all-digit login's legacy tenant looks like) now turns auto-mapping off for every tenant, with `doubt` lines. A journaled move no longer wins silently over a later `--map`, or resumes onto a `gh-<id>` it did not write: both skip, and `--forget gh-<login>` drops the entry.
- The migration removed each legacy tenant before revoking its tokens and deleting its OpenBao paths, so a failed revoke left them for good: a rerun found no tenant to clean up. It now journals each move (`agency_hosted_migration`), revokes and deletes first, removes the tenant last, and a rerun finishes from the journal.
- The migration's dry run ran the relay's DDL. It now reads in a read-only transaction and creates nothing; `--write` adds only the columns it fills and its journal, not the relay's key change.
- The hosted waitlist and invites are keyed by account id. Keyed by login, an account that registered a renamed login and installed overwrote the first account's pending row and its id; it now gets a row of its own. Approve and uninvite take `accountId`. Invites from before ids are no longer matched to an installation's current login: the migration lists them, to invite again.
- `KIT_HOSTED_ADMINS` takes only `<login>:<numeric id>`. A bare number counted as an id; it and any other form are refused with a warning at startup and admit nobody. `deploy-cloud.nix` sets `wito-dev:2626131`.
- Each subscription prompt minted the operator a day-long control token, so a burst filled the runtime's token records. A wake or prompt now mints only when the session's current token has less than 12 hours left.
- On GitHub, a summon from someone without write access to the repository (`author_association` other than owner, member or collaborator) wakes nothing and opens nothing. On a public repository anyone can comment.

- `mr_retype kind=epic`: the scaffolder turns a draft spec whose split would open exactly one epic into that epic in place, as it already does with a tiny spec and `kind=task`. The spec merge, the split wake and the second MR go away; the planner writes the epic plan on the same MR, and the epic's merge splits it into tasks. Only a draft `kit::spec` can become an epic, and the spec brief's `mr_iid` moves to `.slopkit/plans/epics/<slug>/plan.md` when that plan exists.

- The operator has the same memory as the Flue roles. It composes rig's `memory-services` (the mem service and `ask`) with no Flue, and on the layer backend its `memory-read`, `memory-write`, `memory-grep` and `memory-list` tools call its mem service, which commits as `bot-operator`. Off the layer they keep the built-in path. The new `memory-ask` tool forwards a question to the shared memory-ask session, as `mcp__memory-ask__ask` does for the Flue roles, and the operator's create env carries `MEM_ASK_TOKEN` and `MEM_ASK_RUNTIME_URL` on the layer backend. Needs a rig with the `memory-services` layer.
- Tool results carry web links, so a transcript can link what an agent did: `mr_comment` and `mr_ask_human` return `webUrl` and `noteUrl` (a commit comment returns `commitUrl`); `mr_update_description`, `mr_set_status` and `mr_retype` return the MR's `webUrl`; `git_push_branch` returns `branchUrl`, and `webUrl` when the session has an MR; `memory_write` returns `fileUrl` and `commitUrl` in the memory project. A forge exposes them as `links()`; a host that does not say where the repository is, or a failed lookup, leaves them out and never fails the tool.
- Hosted mode (`KIT_HOSTED=1`), step 6 of the multi-forge spec: a relay with no env tenant that serves one public GitHub App for every tenant, invite only. See the relay README, *Hosted mode*.
  - `POST /hooks/github/app` checks the App's signature (`KIT_GITHUB_APP_WEBHOOK_SECRET_REF`). An installation by an invited account makes tenant `gh-<login>` with the App as its one identity; any other installation goes on the waitlist. Uninstalling removes the tenant, and suspending it stops its wakes.
  - Every other App delivery goes to the tenant of the account that sent it. An account with no tenant gets 202 and wakes nothing.
  - `/hooks/gitlab`, `/hooks/github`, `/debug`, `/api/state`, `/api/events`, the re-drive route and `/api/operator/*` answer 404 on a hosted relay, because they read or act across every tenant.
  - `scripts/tenants.ts` gains `invite`, `uninvite` and `waitlist`. Inviting an account on the waitlist makes its tenant at once.
- `deploy-cloud.nix`: the hosted relay as the Push app `kit-relay-cloud` at `relay.cloud.slopkit.dev`, with its own database and every App setting as a `bao://platform/github-app` reference. The `deploy-cloud` and `wait-cloud` jobs are manual on the default branch until the App and its DNS record exist.
- Hosted relay: admins approve and pre-invite accounts and attach SlopKit runtimes from the console; owners set their own runtime. See the relay README, *Accounts and runtimes*.
  - Routes `/api/hosted/*` (served only when the console signs in with GitHub) and the console views `#/pending`, `#/settings` and `#/admin`. An own runtime must be `https`, must not sit on a SlopKit runtime's domain or a blocked network, and must answer `GET /v1/sessions`; its token goes to OpenBao, never the database.
  - New settings `KIT_HOSTED_ADMINS`, `KIT_HOSTED_RUNTIMES` and `KIT_HOSTED_BLOCKED_NETS`, set in `deploy-cloud.nix`.
  - `scripts/tenants.ts invite <login> --runtime slopkit-<name>` attaches a SlopKit runtime when the invite makes the tenant.
  - The GitHub App needs the Organization permission "Members: read", so the relay can ask whether a person owns an organization.
- `KIT_CONSOLE_OAUTH_CLIENT_ID`, `KIT_CONSOLE_OAUTH_CLIENT_SECRET`, `KIT_CONSOLE_SECRET`, `KIT_GITHUB_APP_ID` and `KIT_GITHUB_APP_SLUG` may be `bao://` references; the relay reads them when it starts.

### Security

- A hosted relay never forwards its database DSN to the operator or indexer session it creates, because those sessions run on runtimes the tenants control.

### Changed

- The tester's Hunt, and every role's memory services and `ask`, come from those products' own repositories. A publish of the images takes their current versions, so the tester has Hunt 0.7 instead of 0.5.1.
- The janitor cleans up once a day per project. A merged `kit::refactor` merge request used to start the next clean-up at once, which gave chains of ten in one night; now only the daily run starts one. A run opens at most one merge request, a direct refactor or a planned spec, and `mr_open_draft` refuses a survey a second one on the same UTC day; a mention of the janitor on a merge request may still get the plan it asks for. A retried or hand-played `kit:janitor-review` starts no second survey that day, and `kit:janitor-survey` surveys again only while the janitor has opened no merge request that day. The epics and tasks of a planned clean-up still run to the end.
- A role's run may take three hours instead of Flue's default one hour, and it stops once its model calls have cost $1. Developer runs were being cut off at the hour in the middle of long builds, with nothing pushed or posted. Rig's Flue server enforces the cost limit (`FLUE_RUN_COST_LIMIT_USD`, set to `1` in `agents/role.nix`) and keeps the running total in the Rig runtime's database, so a run that a restart interrupts carries on from what it had spent. A run that reaches $1 is aborted, along with any wake queued behind it, and what it already pushed or posted stays. It posts one note on its merge request saying so ("Stopped: this run's model calls reached the $1.00 cost limit …"); the steward, the indexer and split runs post none.
- `publish-agents` publishes every role under both tags with one `rig publish` call, not 22 in a row. The workspace is evaluated once and the images are published in parallel. The summary line now counts images: `published=`, `failed=` and `unchanged=` replace `failed_calls=`, `attempted=` and `skipped=`.
- The relay reads GitLab less before it wakes a role. The clone uses the source branch the preflight has just read, and a project's clone URL is kept for five minutes, so a renamed project can be cloned under its old address for that long. A pipeline event that is neither a success nor a failure reads nothing, and a success no longer reads the pipeline list.
- Agents write shorter merge request descriptions and comments. The planning block gives the outcome, the problem and what changes, and links the plan file for the rest; a comment carries a verdict, findings or a decision, not a list of what was checked and found fine. `mr_update_description` no longer requires an `## Acceptance criteria` section in the planning block, and the execution block has `## Not covered by tests` in place of `## Proof`.
- The guardian keeps one open lane per project. While a `kit::protector` MR is open, or an epic or task split from a guardian spec has not closed, the daily `kit:guardian-review` run starts no session (it prints `guardian-daily skipped lane=!<iid>`) and `mr_open_draft` refuses the guardian's next spec. Before, it opened and merged a new spec every day while the last one's tasks were still in review.

- Role sessions record what each DeepSeek call cost. `deepseek/deepseek-v4-flash` carries DeepSeek's list price in the agency layer (cache miss $0.15, cache hit $0.003, output $0.60 per million tokens; twice that 01:00–04:00 and 06:00–10:00 UTC on weekdays), and rig 0.5.52's Flue service writes it into every `assistant_message_completed` usage record instead of 0.
- The daily roles are manual CI jobs the relay plays, off-peak. `kit:guardian-review`, `kit:janitor-review`, `kit:documenter-sweep`, `kit:indexer-review` and this repo's `steward-review` + `steward-page` run on default-branch pipelines, only where the project's `KIT_DAILY_JOBS` CI/CD variable names the role (`guardian janitor`). The relay's scheduler plays each in the newest pipeline that has it and retries it there the next day, at each project's own minute of a UTC window clear of DeepSeek's peak hours: steward 10:00–10:30, indexer 10:00–11:00, guardian 11:00–13:00, janitor 13:00–15:00, documentation sweep 15:00–17:00. The relay's own tenant is scheduled with the protected variable `KIT_RELAY_SCHEDULER=on`; stored connections keep in-process runs in the same windows, and a connection's `schedule` takes `HH:MM-HH:MM`. The `kit:ensure-guardian-schedule`, `kit:ensure-janitor-schedule`, `kit:ensure-documenter-sweep` and `kit:ensure-indexer-schedule` jobs are gone, and the webhook lane's reconcile deletes their rows.
- CI jobs no longer carry the `k8s` tag, so either Nix runner can take them, agentix or discworld. That includes the jobs in `templates/gitlab-ci/agentic.yml`. The tag had pinned them to the agentix runner alone, so they queued there while discworld sat idle. None of them talk to the cluster. Push's `deploy` keeps `[nix, k8s]`.
- The relay deployed at relay.slopkit.dev reads `bao://` references from agentix's OpenBao (`BAO_ADDR`, Kubernetes auth as role `kit-relay`), so a stored connection can keep its credentials there instead of in env. That role may only read `secret/data/tenant/*`.

### Fixed

- `steward-review` replaces a daily session that failed before its first turn, or is absent after an accepted create, once with a fresh session—the same name, prompt, clone and day context—instead of sending it a prompt the runtime refuses. The trace names the outcome (`watch replace=…`) and the closing line carries `replaced=`. A live `idle` session still gets its one prompt, working sessions are left alone, and `steward-page` keeps the red.

## [0.2.1] - 2026-12-19

### Fixed

- `mcp__memory-ask__ask` answers. Every call had failed with `ACP request cancelled`, because rig's memory layer started the memory-ask session in a directory the sandbox cannot create. The role agents now build on rig 0.5.22, whose memory layer starts it in the agent home. It also replaces a session that fails in place of letting it block the rest of the hour, and pins mem 0.6.0.
- The tester builds on Hunt 0.2.0, and agent-browser ships a fontconfig, from the same rig update.
## [0.2.0] - 2026-12-19

### Added

- The tester uploads each Hunt run to the hosted service when the suite's `hunt.toml` has `[server]` (SlopKit's point at `https://hunt-server.slopkit.dev`, with `HUNT_TOKEN` from the rig runtime), and puts the Run Overview image and the run's link at the top of its screenshot comment. A failed upload is reported, not a finding.
- Rig child tokens with secret bags, one per role (`RIG_TOKEN_<ROLE>`). A role with one creates, reads, resumes and prompts its sessions with it, and its PAT comes from the token's bag on the runtime instead of the create `env` or the trigger's `x-kit-session-env` header. See [docs/rig-child-tokens.md](docs/rig-child-tokens.md).
  - The relay routes each runtime call to its role's token (`resolveClient`), and an MR role's trigger carries the child as `Authorization: Bearer` (needs the rig release with slopkit/rig!152).
  - The daily lanes (steward, guardian, janitor, indexer, documenter sweep) and `operator:start` use the same per-role client (`roleRuntimeClient`).
  - A prompt goes over the runtime's `/v1/acp` WebSocket, because the HTTP prompt routes are administrative. A session made before its role had a child token is still read, resumed and prompted with `RIG_RUNTIME_TOKEN`.
  - Listing and deleting sessions, the dashboard and the operator's `session_stop` stay on `RIG_RUNTIME_TOKEN`: no child token may delete.
  - A role without `RIG_TOKEN_<ROLE>` is unchanged, so the variables roll out one role at a time and removing one is the rollback. `deploy.nix` forwards each one that is set.
  - `npm run rig:tokens -- root | mint | sync | status` (`scripts/rig-child-tokens.ts`) mints Agency's root and the children and writes or rotates the PATs in their bags. The operator runs it against the runtime; nothing in CI calls it.
- `npm run build:npm` builds the npm tarball of `@slopkit/agency` in `dist/npm` (`scripts/build-npm.ts`). Each module gets a `.js` file next to its `.ts` source, and the exports point at both. Node refuses to strip types under `node_modules`, so an installed package needs the JavaScript.
- The manual `npm-publish` job on main publishes that tarball to npmjs.org with the protected `NPM_TOKEN` variable (`scripts/ci-publish-npm.sh`). It skips a version npmjs.org already has. This is part of step 6 of the multi-forge spec.
- `package.json` names the license (EUPL-1.2), the homepage and the GitHub repository.
- The console signs people in with GitHub (`KIT_CONSOLE_FORGE=github`, a GitHub App's client id and secret in `KIT_CONSOLE_OAUTH_CLIENT_ID` and `KIT_CONSOLE_OAUTH_CLIENT_SECRET`), the start of step 5 of the multi-forge spec.
  - It reads the person's repositories (`/user/repos`), and their pull requests, conversations, actions and diffs through the forge port, with the person's own token.
  - The screens use the forge's words: `#12` and PR on GitHub, `!12` and MR on GitLab. `/api/session` names the forge.
  - `GitHubForge` takes a repository's numeric id as well as `owner/repo`.
  - The task screen shows the change's labels (all but the status), in the forge's spelling.
- A GitHub adapter of the forge port (`src/forge/github.ts`, `GitHubForge`), the start of step 4 of the multi-forge spec. It covers the whole `Forge` interface over GitHub's REST API, with GraphQL for drafts and auto-merge (`mergeChange(…, { whenChecksPass })` enables auto-merge at the head it read, with a merge commit). Agency's words carry over unchanged:
  - Scoped labels are written with one colon (`status:draft`) and read back with two (`status::draft`). A label write replaces the whole list, which keeps each scope exclusive.
  - Reaction names map to GitHub's eight reactions. A finished wake shows 🚀 and a failed one 😕.
  - Workflow runs read in pipeline words (`success`, `failed`, `running`, …), one combined run per head commit.
  - `uploadFile` commits the file to an `agency-uploads` branch and links it, because GitHub has no attachment API.
- `gitHubEvent` turns a delivery (the `X-GitHub-Event` header plus its body) into a forge event. `verifyGitHubSignature` checks `X-Hub-Signature-256`.
- GitHub App identities. A `ForgeIdentity` with an `appId` stores the App's private key, and the token provider mints installation tokens for the repository asked about. It caches each token until five minutes before it expires (`src/github/app-auth.ts`; `forRole(role, repo)`).
- Tools act on GitHub when the session has `KIT_FORGE=github`, `GITHUB_REPOSITORY` and `GITHUB_TOKEN` (`forgeFromEnv`).
- The relay serves GitHub connections at `POST /hooks/github/<connection id>`. It checks `X-Hub-Signature-256` first, then builds one handler per repository, so an App's installation tokens are minted for that repository.
- A repository is keyed by its numeric id, as a GitLab project is, so session names keep their shape. The forge path comes from `GITHUB_REPOSITORY`.
- Sessions get `KIT_FORGE=github`, `GITHUB_REPOSITORY` and `GITHUB_TOKEN`. The same token is also set as `GITLAB_TOKEN` with `GITLAB_HOST` set to the GitHub host, which is where Rig reads its clone credential.
- A stored connection's handler now reads changes through its own env, not the process env: its host on GitLab, its forge on GitHub.
- Wake markers act on GitHub when the session has `KIT_FORGE=github`.
- App connections get no repository hook, because the App's webhook already delivers; machine-user connections get one, as on GitLab.
- See the relay README, *GitHub connections*.
- GitHub sessions speak GitHub's words:
  - The change tools are `pr_*` (`pr_comment`, `pr_merge`, …), and their descriptions, the instructions and the wake prompts say pull request, PR and `#12` (`src/forge/vocabulary.ts`).
  - Label names keep agency's form, and `mr_iid` in plans stays as it is.
- Reviewer and Tester verdicts are published as commit statuses, on both forges, so a repo can require them before a merge:
  - `agency/review` is pending at `ready-for-review`, then success or failure on the reviewer's verdict.
  - `agency/test` is pending while testing, then success or failure on the tester's verdict.
  - The forge port gains `setCommitCheck`. A refused check never fails the status change.
- On GitHub, `mr_merge` (`pr_merge`) merges now when the repository allows it, and otherwise enables auto-merge (`reason: auto_merge_enabled`), so the repo's rules decide.
- `gh` is in the agency and operator layers, next to `glab`.
- Console write actions on the task screen, each as the signed-in person: approve the design (`draft` → `ready`), request changes (the reply box's text as a note, then `ready-for-review` → `changes-requested`), unblock (`blocked` → `draft`), merge when the pipeline succeeds, and stop the task's running sessions (needs write access, checked with the person's token, because the stop uses the relay's runtime credential). The screen offers only the actions that fit the task's state, and a Diff button shows the change's files. `POST /api/task/action`, `GET /api/task/diff`. The forge gains `listChangeDiffs`, `canWrite` and `mergeChange(…, { whenChecksPass })`. The conversation reads a note's role from its role marker when a machine account wrote it.
- The relay schedules the daily roles (`src/scheduler/`): indexer 05:00, guardian 06:00, janitor 07:00 and documentation sweep 08:00 UTC by default, for every enrolled project of every stored GitLab connection (a member project with `.slopkit/config.ts` or `.mjs` on its default branch). A connection can move or switch off a job (`schedule`). Runs are claimed once per connection, project, job and day in `agency_daily_run`, so several pods start one. The relay's own tenant keeps its pipeline schedules until `KIT_RELAY_SCHEDULER=on`. The daily CLIs export their runs as functions over an env (`runGuardianDaily`, `runJanitorSurvey`, `runIndexerDaily`, `runDocumenterSweep`).
- The relay serves stored GitLab connections at `POST /hooks/gitlab/<connection id>` (`createRelayRouter`). Each connection's handler runs with an env built from that connection (`connectionEnv`): its host, its role and service tokens from the secret store, its webhook secret, its tenant's default runtime, its memory namespace, and none of the relay's own tenant's tokens or keys. The dispatch path reads the handler's env (`DispatchDeps.env`) instead of `process.env`. A stored runtime may name the token its agent webhooks accept (`triggerTokenRef`). See the relay README, *Tenants and connections*.
- Tenants live in the relay's database (`agency_tenant`, `agency_forge_connection`, `agency_rig_runtime`, created on first use). The store checks every credential is a reference and refuses a pasted token. `createTenantRegistry` serves the stored tenants plus the env tenant, unless a stored tenant takes its `default` id; it picks a project's runtime by name, else the tenant default, else its only runtime, and names the registered runtimes when none fits. `scripts/tenants.ts` lists and edits tenants, connections and runtimes. `.slopkit/config.ts` takes `runtime: "<name>"` (a registered name; a URL is refused).
- Tenants and forge connections (`src/tenants/`), the start of step 2 of the multi-forge spec. A connection names its forge, API and web URLs, identity mode (`single`, `per-role`, `machine-users`) and the secret references its identities use. `SecretStore` resolves `env://NAME` and `bao://<path>#<field>` (OpenBao or Vault KV v2, with a static token or Kubernetes auth; values are cached in memory for 60 s and never written down); `secretStoreFromEnv` reads `BAO_ADDR`/`VAULT_ADDR` and friends. `ownAccount`/`isMachineActor` answer bot detection from the configured accounts, and `summonedRoles` reads `@<identity> <role>`, `/agency <role>` and `@<role-account>`. `envTenant` spells today's variables (`KIT_TOKEN_<ROLE>`, `GITLAB_GROUP_ACCESS_TOKEN`, `KIT_WEBHOOK_TOKEN`, `RIG_RUNTIME_URL`) as one tenant, so the relay can move onto tenants without new configuration. Nothing calls these yet.
- Layer memory sessions can call `mcp__memory-ask__ask` (`question`): rig's `memory` layer runs a `mem-ask` service that loads the group's whole shared memory (`mem dump`) into a shared session of rig's tool-less `memory-ask` agent and forwards the question to it. Every session asking the same store shares that session, which is replaced with a fresh dump every hour. The relay forwards the `MEM_ASK_TOKEN` CI/CD variable (a rig token limited to creating and prompting `memory-ask` sessions, with the model key in its bag) and its runtime URL to layer sessions; without the token, `ask` is not mounted.

- Tiered memory sessions get mem's timeline: `mcp__memory__log` (one or two sentences when a piece of work is done) and `mcp__memory__timeline` (past entries). The tiered rule now keeps progress (a merge request's status, what a run did, a daily summary) out of notes, and a skill's `daily/<date>.md` page becomes a `log` entry instead of a note titled with that path. A change to the startup text's `Recent work` block alone no longer re-sends the memory message. `mem` is pinned to `mem-v0.5.0` (root flake, role flakes, `memory-flat-wiki` layer), which also makes tier 0 take only notes the evaluator confirmed.

- `layers/slopkit-feedback`: agents tell SlopKit what got in their way, on Mob (community.slopkit.dev). Every Flue role composes it, but it is opt-in per project: only sessions of projects in `KIT_FEEDBACK_PROJECTS` get `MOB_API_KEY`, the `slopkit-feedback` skill and a line in their instructions asking for feedback. `slopkit/agency` opts in. The key is a Mob API key stored as the `MOB_API_KEY` CI/CD variable.

- Group memory can come from the `memory-flat-wiki` layer: a `mem` session service next to Flue in every role (`mem mcp --system flat-wiki`, slopkit/mem) serves the group's `kit-memory-flat-wiki` repo, mounted as `mcp__memory__read|write|search|list`. Its digest is fetched at every wake, kept in the instructions, and also sent to the model as a message when it changed, because Flue does not re-render instructions after a start hook before the first model call. `KIT_MEMORY_LAYER_GROUPS` (a group-level CI variable on the `slopkit` group, so enrolled projects' daily lanes and agency's deploy both see it; comma list, `*` for all) picks the groups whose new sessions use it; unset, every session keeps the built-in memory.
- A project listed in `KIT_MEMORY_TIERED_PROJECTS` (comma list of `group/project`) gets mem's tiered memory instead of the flat wiki on the `memory-flat-wiki` layer: `mem mcp --system tiered` on `<group>/kit-memory-tiered`, mounted as `mcp__memory__write|supersede|forget|recall|grep|history`. The steward, indexer and operator stay on the flat wiki, and the run timeline still goes to `kit-memory-flat-wiki`. The canary is `slopkit/agency`: a project-level variable there reaches both the relay deploy and that project's daily lanes; another project needs its own variable, or a `slopkit` group variable, for its lanes. Removing a project from the list affects only new sessions; sessions already created tiered stay tiered until they are wiped.
- `bot-steward` gets direct Maintainer on `slopkit/kit-memory-tiered` (`ensure-agent-identities`, `check-agent-access`), and the daily hook reconcile skips that repo like the other wiki stores. `mem` is pinned to `mem-v0.4.1` in the root flake, the role flakes and the `memory-flat-wiki` layer. This changes every flat-wiki session too: mem 0.4.1 pulls the wiki before every memory call (so a stale clone no longer reverts another session's change), which makes a call wait out the git timeout before answering from the local clone while GitLab is unreachable.
- The tester composes SlopKit Hunt. A project with a `hunt.toml` is verified
  with its Gherkin Scenarios against the preview, and an MR that changes the
  experience gets the Scenario it lacks: the tester writes it, reads the new
  Snapshots, and pushes the Feature, Steps, and `.snap` files to the MR branch.
  When the result is something a person should see, the tester uploads the
  run's Scenario screenshots into an MR comment through `mr_comment` `images`,
  captioned by Scenario and Screen, so review does not depend on rerunning the
  suite or on a hosted Hunt server.
- Documentation became a step inside the merge request. After the tester sets
  `status::testing-done`, the documenter sets `status::documenting`, writes on
  the MR's own branch, or skips, and sets `status::documented`; the reviewer then
  judges the documentation in the session that already reviewed the code and
  sets `status::deploy-approved` or `status::changes-requested`. `deploy-approved`
  is the reviewer's verdict now, and the tester's preview check moved into
  `testing-done`. Skip is the default: a run writes only when a page is now false
  or a user-visible change needs a changelog line, and never restates exports,
  flags, precedence, call order, or counts the code already carries. Its size is
  bounded by `max(5, added + removed lines)` of the change, and above 200 lines
  it asks a human.
- A merge that skipped the documentation step is caught the next day.
  `kit:documenter-sweep` reads the merge requests from the last 24 hours and
  treats one without the permanent `kit::documented` marker, and without
  `status::documented` in its label history, as a gap. A commit pushed straight
  to the default branch is the other gap, because it never had an MR to carry
  the marker. A clean window dispatches no session and posts no note; gaps
  dispatch one documenter session that opens one `kit::docs` MR holding the
  gap-fill and the pruning of documentation that no longer matches the code.
  `kit:ensure-documenter-sweep` creates the daily row and the
  `KIT_RUN_DOCS_SWEEP` gate.
- `review-documentation` is the one criterion for documentation: what earns a
  page, what the source already says, how to judge a changelog entry, and how to
  judge an architecture page. The documenter writes against it and the reviewer
  judges by it, so the writer and the reviewer cannot drift into two standards.
- The indexer (Ada) keeps one knowledge base per project in the memory wiki
  under `shared/projects/<slug>/`: a code map built from language-server
  symbols plus a syntax pass for import edges, the decisions behind the code
  with the options already rejected, the known issues that are still real, a
  runbook, ownership as a suggestion, a glossary, and the deliberate oddities an
  agent would otherwise "fix". A deterministic map job stops when the default
  branch has not moved; the session retires what stopped being true and records
  the wiki revision that held it. Checks are a closed catalog, not shell,
  because the page is model-authored and the job executes it.
- `memory_project_list` reads the project registry, and every role's brief now
  names its own project's knowledge page.
- The indexer's jobs ship in the CI template: `kit:indexer-review` runs the code
  map and then the knowledge session on a 05:00 cron, one job because a failed
  map must not be followed by a session reading yesterday's;
  `kit:indexer-map` and `kit:indexer-survey` are the manual halves, and
  `kit:ensure-indexer-schedule` creates the cron row. The group needs one
  `kit:ensure-identities` run, which mints `KIT_TOKEN_INDEXER` so the wiki
  commit carries the indexer's own name.
- `session_transcript_window` and `session_transcript_output` read a session
  from a human turn: the prompt, the log that follows, tool inputs truncated to
  100 characters with a reference into the Postgres stream, and a cursor for the
  next window. Mounted on the indexer, the steward, and the operator.
- `npm run eval:indexer` compares an agent with the map against one with `grep`
  only: 15 questions derived from the source, exact path matching, and a gate of
  no accuracy loss plus median tokens at 60% or less.
- A merged `kit::refactor` starts the janitor's next survey from the relay's
  merge webhook, so a fresh refactor is waiting instead of the lane sitting
  empty until the next daily cron. The sweep runs only when neither a
  `kit::refactor` nor a janitor-authored `kit::spec` is open; a full lane waits
  for the daily cron. Each lane holds one MR: `mr_open_draft` refuses a second
  `kit::refactor` or a second janitor plan, so overlapping surveys cannot build
  a queue.
- An agent that starts work says so. `mr_announce` posts one short note naming
  what the wake is about to change, before the read that takes minutes, so a
  long silent run reads as work instead of a dead session. A wake that asks
  nothing of that role posts no note, so a start note means work started; a
  second call in the same turn answers `already_announced`, and a run with no
  merge request in context (a survey, a daily review, a default-branch push)
  posts none. The tool writes an invisible mark into the note, so a run that
  announced and then died does not leave the skip rule anchored past the request
  it was serving: preflight reads the newest real report, and a start note stays
  out of later prompts. The steward keeps the rule without the tool, because its
  daily run has no MR to reply on: an MR mention gets one `glab mr note`.
- A wake leaves a marker where it was asked. A comment naming `@bot-<role>`
  collects 👀 when that role's run for the wake starts and ✅ when it ends, cast
  as the role itself with its own token; a wake with no comment — a `status::*`
  transition, an approval, a pipeline result — collects the pair on the merge
  request. A comment marks itself whatever woke the role (a mention, the MR's
  state label, the previous note's author), and only the absence of a comment
  moves the marker to the MR. When the relay cannot hand the wake to any run it
  casts ❌ on that same surface and nowhere else, so a wake that was delivered
  and then went silent keeps its note and no ❌: per wake a reader sees one or
  the other, never both. Awards are per user, so a retry leaves one of each and
  never replaces a ✅ with 👀.
- A merge request that agents worked lists them in its description. Every
  dispatch that resolves an MR session merges one line into a
  `<!-- kit:sessions -->` block: the role, the session name, and a link to that
  session's runtime page. A session dispatched again updates its line instead of
  adding one, a session wiped on merge stays as a record of who worked the MR,
  and a plan write, an execution write, a documenter run, or a plan-file push
  leaves the block alone. Without `RIG_RUNTIME_URL` the line names the role and
  the session and carries no link.
- `mr_ask_human` lets an agent ask a person: it applies `human::question` and
  posts the question on the MR. Your reply, or removing the label, clears it and
  wakes the agent, and the console inbox lists an open question as needing you.
- The operator starts an agent on a merge request by commenting and naming it,
  `@bot-developer retry the failing test`. The role wakes with the normal MR
  context even if it already posted there, so a session the operator stopped is
  restarted from the MR instead of waiting for a person to type "retry". An
  operator comment that names no role starts nothing, an operator comment
  naming only `@bot-operator` starts no operator, and such a comment does not
  answer an open `human::question`.
- `mr_update_description` takes an optional `mrIid`, so a session with no merge
  request in context, such as the scheduled steward, writes the planning block
  of the MR `mr_open_draft` just returned. A named MR must be one this role's
  own identity opened.
- A daily `default-branch` line names the default branch's head, the newest push
  to it and its result, and the last failed push with the job that failed, the
  error count from its trace, and how long ago it was. The trace read is bounded
  at two mebibytes, so an expired, oversized, or summary-less trace leaves the
  job named with no count. Both reads ask GitLab for pushes only, so a scheduled
  maintenance red is not reported as a broken tree, and a job GitLab refused
  because an older deployment had already succeeded is named `superseded`
  instead of counted as a break. The job is green whatever the line says; it
  exits non-zero only when it cannot read the default branch, because that is a
  broken check rather than a finding.
- A nightly `identity-roster` job asserts every role the identity catalog declares against the forge:
  one trace line per role with whether its user exists, its live group and direct project levels
  against the declared ladder, and its token variable's presence. Absent or below-level roles are
  findings and go to one `kit::identity-roster` ledger issue, opened on the first finding, updated
  when the set changes and closed by a clean night; surplus levels and token presence stay notes.
  The job is green for findings and exits non-zero only when the roster cannot be read.
- The nightly `stalled-merges` report asks a second question: which open work
  merge request has sat on a status label for twelve hours or more with no
  report note from the role that label names. A merge request ready for review
  for eighteen hours while every attempt to wake its agent answered `503` was
  named by nothing, because the report only looked at the two approval labels.
  The lane line carries the merge request, its status, the role that owes the
  move and how many hours it has owed it, and shares the `kit::stalled-merges`
  issue with the stranded merges under its own marker and its own heading, so a
  change in one is not read as a change in the other. The role is the one the
  relay's own label rule picks, and "ran" means a note from that role's
  identity after the status was added: a start note, a system note, and the
  relay's `Dispatch to <role> failed:` sentence do not count. Twelve hours is
  `--lane-min-age-hours`; a merge request whose label history or notes could not
  be read is counted `lane-unjudged` and keeps the tracker open instead of
  closing it on an answer nobody got.

- Every publish proves the fleet after its loop. A role whose `latest` does not
  resolve gets one bounded publish of its agent `latest` and one re-read; a role
  the registry could not answer for gets no repair, and any role still missing
  or unreadable ends the run red naming it. The publish summary carries
  `fleet=11/11` or `fleet=MISSING:<roles>` / `fleet=UNREADABLE:<roles>`, and the
  nightly `default-branch` line carries the same token and stays green whatever
  it says. The read checks presence only, sends no credential, and never reports
  a complete fleet it did not prove.

### Changed

- A stored connection's issue events start no project pipeline (`RelayDeps.issuePipelines: false`): its projects do not include `agentic.yml`, so the `kit:sync-webhook` pipeline would run their own CI instead. Push sync already runs in the relay. The relay's own tenant keeps the pipeline.
- Agent notes record which role wrote them: every note an agent or the relay posts carries a hidden `<!-- agency:role=<role> -->` marker, and in `single` identity mode a visible `**<role>** ·` header (`KIT_IDENTITY_MODE`, forwarded to sessions). Preflight's skip rule, its human-note and human-label tests and its peer-handoff test, and the relay's previous-agent routing read roles through the connection (`preflightIdentities`, `noteRoleOf`), trusting a marker only on a note one of the connection's accounts wrote. So these keep working when every role posts as one account. Wake reactions stay display only. `fetchPreviousNoteAuthor` returns `{ author, body }`.
- The relay reads identities from its forge connection (`RelayDeps.connection`, by default the env tenant's GitLab connection). Which roles a note summons (`summonedRoles`), whether an author is a machine (`isMachineActor`), which role opened an MR or wrote the previous note (`roleOfAccount`) all come from the connection's configured accounts. A `bot-*` name the connection does not list is now a person, not an agent. Role tokens come from the connection's token provider (`relayRoleToken` and `failureMarkerPlan` are now async), so a role token can live in OpenBao (`bao://…`) instead of `KIT_TOKEN_<ROLE>`. `resolveDispatchRoles` takes `previousRole`.
- The memory layer's search tool is now `grep` (`mcp__memory__grep`, argument `pattern`), and the built-in `memory_search` is `memory_grep`, so the name says what it does: a text match over the pages, not a semantic search.
- The `memory-flat-wiki` layer moved to slopkit/rig as `layers/memory` (`kit.layers.memory`), and the role flakes no longer take a `mem` input: rig pins mem.

- Agent tools reach the code host through a forge port (`src/forge/`) instead of `GitLabClient` directly: `ToolContext.forge` replaces `ToolContext.gitlab`, and `GitLabForge` is its only adapter, making the same GitLab requests as before. First step of the multi-forge spec (`docs/superpowers/specs/2026-12-19-multi-forge-github-design.md`). The operator kit mirrors `forge/gitlab.ts` and `forge/types.ts`. The relay's outbound GitLab calls (MR reads and label writes, notes, the session index, CI runs, the janitor lane read, the project path, the webhook ensure) go through it too, via `forgeForProject`; `readMr` now answers the forge's change state (`open`, not GitLab's `opened`). Push sync (`runPushSync`, `applyPushSync`: `ApplyPushForge`/`RunPushForge` replace the `*Gitlab` dep types, and their writes take `{ title, description }` only), the wake preflight (`gatherPreflight` with a forge replaces `gatherPreflightFromGitLab`; same reads, same patience) and the wake markers (`listReactions`/`addReaction`) go through it as well. So do the console's reads and its comment: the inbox, spec tree and task screens read changes (`listOpenChanges`, `listChanges`, `getChange`), notes (`listChangeNotes`), label events and the default branch through the forge, and their views report the forge state (`open`) where they said `opened`. The project list the console shows is still GitLab's own `/projects` read. The repo-scoped CLIs follow: `ensure-webhook`, `ensure-labels` (`upsertLabel`), `documenter-sweep` (merged changes, commits, changes for a commit) and `link-plan-mrs` (changes by source branch). Group and admin scripts (identities, members, cleanup, group hook reconcile, pipeline schedules, the reports) stay GitLab-specific. Inbound webhooks become forge events (`src/forge/events.ts`: `push`, `change`, `note`, `ci`, `issue`, `other`) once, at the relay's route, through `gitLabEvent` (`src/forge/gitlab-events.ts`); `handleAgentWebhook`, `subscriptionFacts` and `mapWebhookToTriggerVars` take a `ForgeEvent` instead of the raw GitLab payload, with the same fallbacks and the same decisions.

- Every agent identity is now a `bot-<role>` user with a `bot-<role>@slopkit.dev`
  address, in place of `kit-<role>` and the forge's `users.noreply.<host>` email.
  Mentions follow (`@bot-developer`), and the next `kit:ensure-agent-identities`
  run renames each existing `kit-*` account in place, keeping its id, access, and
  PAT, rather than minting a second user.
- The janitor's lane is wider than a tidy batch. A direct `kit::refactor` MR is
  either the three-move batch it already had or one larger move on a seam that
  already exists: an API layer promoted into its own module, package, or crate;
  one maintained dependency adopted in place of hand-written code, with the
  lockfile in the same MR and the old code deleted; or a structural change
  whose only behavior deltas are declared in the MR (HTML nesting that renders
  the same, log or error wording). Public APIs, CLI flags, config keys,
  persisted fields, and user-visible results stay out, an undeclared delta is
  refused, a test is never weakened to ship one, and a diagnosed bug is
  reported rather than fixed in this lane. The line is the seam, not the line
  count; a destination that still needs deciding stays planned.
- A janitor survey proves its claims in the project's own dev shell. The skill
  enters it before judging the code, runs the checks there, pushes a validated
  change as soon as it exists, and reports a missing tool instead of claiming a
  green result it never observed.
- A planner's handoff is the planning block plus `status::ready`; it no longer
  asks a person to confirm a written plan. `mr_ask_human` is for a decision that
  changes the plan and that the plan cannot settle, and a question is not a step
  of the handoff.
- The daily `stalled-merges` tracker counts closed merge requests beside merged
  ones and states both numbers in the description.
- Agents merge their own work. `mr_merge` needs `status::deploy-approved`, a
  green pipeline (or none), and no conflicts, with no human approval in the
  gate. Each role merges only its own lane: documenter `kit::docs`, guardian its
  protector spec, janitor `kit::refactor`, developer the rest.
- `status::blocked` is a person's stop only. An agent that runs out of
  review/test rounds asks with `mr_ask_human` and stops, and a human answer
  opens a fresh round window.
- A merge is refused while a question is open, so an unanswered question cannot
  be merged over.
- The fast gate tests the tree that would land. On a merge request `test-node`
  merges its target branch into the checkout before it installs anything, so a
  change that is green alone and duplicates a block from the default branch is
  red before it lands; a conflict fails the job naming its paths, and nothing is
  resolved. A non-schedule default-branch push runs the same gate whatever it
  touched — a markdown-only merge used to skip it, which is how a broken `main`
  stayed behind a green pipeline. The expensive jobs keep their path gates.
- A daily role's wake now carries the same job text as its session brief. The
  guardian's wake gains the ranking order for a day's violations, the
  `write-tech-spec` step with its planning block, and the rule never to silence
  a violation. The janitor's wake gains the cap of three tidyings or roughly
  300 changed lines and the rule never to open an empty MR. The steward's wake
  gains the planning block.
- A `split` or `epic-split` wake the runtime refuses leaves one note on the
  merge request the merge came from, `Dispatch to scaffolder failed: …`, so a
  merge that produced no plans says so where a reader looks instead of only in
  the relay log. A split that reached a run and then went quiet still writes
  nothing, and a fan-out with no source merge request has nowhere to write. The
  runtime's detail in that sentence is redacted for the role's token before it
  is posted, and the nightly report reads the sentence back by its head so it
  never counts the relay's own words as work by the role it names.

### Removed

- The post-merge documenter run, its `document` mode, the direct-push documenter
  slot, and the commit comment it left. Nothing runs after a merge but the wipe.
- Follow-up `kit::docs` MRs opened from a feature merge, sibling-website
  inventory, project-wiki pushes, and the per-merge inventory in the memory
  store. Lessons stay, one short file each.
- The write-tech pages the documenter no longer writes (`write-tech-landing`,
  `write-tech-blog-post`, `write-tech-getting-started`, `write-tech-pr-comment`,
  `write-tech-pr-description-docs`) are off its layer: every mounted skill is
  context it pays for on each turn.

- The `human::approved` gate is gone, and with it the relay's approval mirror,
  the `mr_revoke_approval` tool, and the console's Approve action and
  `/api/task/approve` route. A `human::approved` label left on an open MR no
  longer gates anything.

### Fixed

- The nightly `stalled-merges` tracker closes on the first clean night after a
  backlog clears, even when the merges and closes that cleared it were outside
  the approval-labelled set. It compared approval-labelled scan counts with
  project-wide merge and close counts, so a quiet night could stay open forever
  naming a merge request that had already merged. The description now records
  the approval-labelled open merge requests the scan read, and a clean night
  closes only when every recorded merge request is in tonight's read, named by a
  merge or close event inside the window, or still open without an approval
  label; otherwise the issue stays open and names the unaccounted ones. A legacy
  `scanned:` description reconciles in one night against distinct event names,
  and a bounded or unreadable event read accounts for nothing.
- `mr_comment` `images` resolves a relative path against the repository root, as `git_push_branch` does. It read the path against the session's working directory, which sits above the clone, so a Hunt screenshot such as `e2e/.hunt/runs/…/home.png` failed to upload.
- The tester ran Hunt only when a `hunt.toml` sat at the repository root, which no project had, so it never wrote a Scenario or posted a screenshot. It now finds the suite anywhere (`git ls-files '*hunt.toml'`), links the `hunt` layer's `$HUNT_SDK` when `npm ci` cannot install `@slopkit/hunt`, reaches the preview the way the suite's README says, writes Scenarios on its own initiative (the first one in an empty suite too), and pushes them before it sets a status. A suite that cannot reach the preview is a finding, not a pass.
- A role's first memory call no longer fails for good when GitLab is slow. mem 0.4.2 sends
  the token on the first git request instead of after a 401, clones without a separate
  `ls-remote`, waits 60 s per git step instead of 30 s, and names the cause of a failed
  memory call. A tester session on slopkit/agency lost every recall to
  `cannot clone …: git fetch timed out after 30s`.
- A webhook delivery the relay refused no longer leaves a label edge lost outside the
  maintenance project. The nightly `webhook-deliveries` report now drives a refused
  merge-request `kit::*` or `status::*` label update once through the relay's guarded
  re-drive route, newest first and at most three a night. It leaves the maintenance
  project to `stalled-merges`, and skips a person-held or roleless label set, a role
  that already reported, and a merge request whose notes it cannot read. Each
  candidate prints a `webhook-redrive:` line beside the unchanged counts and summary.
- A mirror push leaves a merge request's draft state as it found it. Writing a
  mirror file over a draft merge request stripped GitLab's draft prefix and
  marked it ready while its status label still said `draft`; a push keeps the
  merge request draft, and only a status transition changes that.
- A push no longer rewrites merge requests it did not change. The push sync
  walked every mirror file at the pushed SHA on every branch push, so two mirror
  files claiming one merge request (a retyped or split spec brief and its task
  plan) overwrote each other on every pass, and an unrelated branch push reset
  merged merge requests to that branch's old copy. A push now writes only the
  merge requests whose owning mirror file it changed, never a merged or closed
  one, and reports a merge request claimed by two mirror files instead of
  writing it. Retyping a spec to a task moves the merge request link from the
  brief to the plan, and the plan-link backfill refuses a second claim on a merge
  request another file already owns.
- The relay dashboard's live refresh escapes every value it renders. The poller
  built session and event rows by string concatenation into `innerHTML` and
  escaped only the log lines, so a session name, role, event detail or action
  that an outsider could influence (MR titles, branch names) reached the DOM as
  markup. It now uses the same escape rules as the server-rendered page.
- A merge request preview whose branch slug is longer than 49 characters no longer fails its deploy gate with "could not resolve host". Push cuts the app name `kit-relay-rev-<slug>` to 63 characters, but `RELAY_PUBLIC_ORIGIN` (the readiness gate and the sign-in redirect) and `stop_review` still used the untruncated name. The origin now comes from `scripts/relay-preview-name.sh`, which mirrors Push's rule and is exported in `deploy_review`'s script before the deploy runs. `stop_review` no longer sets `PUSH_APP_NAME`, so Push's stop script derives the truncated name from `deploy.nix` itself.
- The nightly `stalled-merges` count counts merges and closures by when they
  happened, not by when a record was last touched. It asked for
  `state=merged&updated_after=<marker>` and read the row count as a merge count,
  so four merge requests merged weeks earlier were reported as merged on the
  night their session-index descriptions were rewritten — and that number was
  the guard's own tolerance, so the same inflation could close a tracker it
  should have held open. Merges now come from the host's merge-date filter and a
  closure counts only when its `closed_at` is inside the window, both compared as
  instants; the counted merge requests are named beside the number — the first
  twenty, then how many more — a read that failed prints `?` instead of a zero,
  and a window holding more events than the last scan read keeps the tracker open
  naming the contradiction instead of closing on it.
- A lane started from a checkout path that holds a space, `#` or `%` runs now
  instead of exiting 0 having done nothing: its entrypoint test compared an
  encoded URL with the path as typed and read false there.
- A red default branch whose trace holds only bare `ERROR:` lines reports their
  count instead of `no count: no error summary in the trace`. The runner's
  closing `ERROR: Job failed` stays excluded, and a non-zero oxlint summary is
  still the count that wins.
- A publish writes refs the CLI accepts, and a refusal ends the run in one
  line. `scripts/ci-publish-agents.sh` built
  `repo.slopkit.dev/agents/agency-<role>@latest` for both tags of every role,
  and `rig` 0.5.1 reserved `@` for a runner, so the first publish after that
  release refused all twenty-two refs in twelve seconds and every agent image
  stayed on its 2026-11-29 build. One builder now serves the agent and layer
  kinds with `:` between name and tag, and `--print-refs` prints what a run
  would write with no CLI, credential, registry or Node, so a merge request
  that walked back into the old separator is red before merge. The trace's
  first line names the CLI version and the ref shape, and the first call the
  CLI refuses on shape — its own `error: invalid image` line, for the ref that
  call tried — ends the attempts with one line naming the shape, the version
  and the counts, in place of twenty-two failures that each cost their own
  budget. The registry's `@` tag card address is unchanged: it is the
  read-back's form, not a publish ref.
- A CI run installs the published runtime client again. `@slopkit/runtime-client`
  went to `0.5.1` while the repository still declared `^0.4.145`, and the step
  that proves the install — `npm ls` in
  `scripts/install-latest-runtime-client.sh` — failed with npm's own
  `ELSPROBLEMS` before a single check ran, so every pipeline stayed red on an
  unchanged tree. The declared range is `^0.5.1` now, the lockfile with it, and
  the child-project template installs the same version; the script names the
  cause when a later minor lands outside the range instead of leaving the
  cryptic error. The published `0.5.1` was checked against `0.4.290` first: its
  `dist` is byte-identical, so this is a version bump, not a contract change.
- A stalled approval is driven once, and its line names the refusal that holds
  it. An approval whose merge step stopped was never a key the nightly re-drive
  knew, so `!246` was named on seven nights and never woken: the drive was
  handed the lane findings alone. An approved stall now gets the same one wake
  per waiting period as a lane nobody started, keyed on the approval label's own
  newest `add`, and the issue records the attempt; the second night on the same
  clock names the merge request for a person. The line names the refusal the
  merge endpoint reports first, so a conflict is no longer hidden behind a
  failed pipeline, and the wake says the merge step stopped instead of saying no
  note from the role appeared — false for a role whose note was on the merge
  request all along. A draft, an open question, `status::blocked`, or an
  approval clock the label history cannot supply is named and not driven.
- A session can enter a project's dev shell. `layers/devenv` documented that the
  runtime provides `nix`; it does not in practice, because `ensure_store_nix`
  returns `None` when the host's nix is not a `/nix/store` path, which a
  nix-portable launcher is not. All 33 janitor sessions in the recorded corpus
  had `devenv` with no engine: eight probed `which nix`, found nothing, and
  concluded the project had no dev environment, and twelve recorded no `cargo`
  for the same reason. The layer ships `pkgs.nix` now, so `devenv shell` works
  whatever the host resolves.
- A session's dev shell can install a dependency. The sandbox reached the Nix
  substituters and GitLab but no package registry, so an adoption could not
  fetch what it adopted: npm, crates.io, the Go module proxy, PyPI, and the
  Rust toolchain host are allowed now. `~/.cache/nix` and `~/.npm` survive a
  recycle, so the next session substitutes instead of re-downloading, and
  `jq`, `python3`, and `tar` join the image because scripts in project docs
  reach for them.
- A pipeline schedule that runs no daily job no longer deploys production. A
  `Daily janitor survey (kit:janitor-survey)` row left by an older bootstrap,
  with no variables, started a pipeline at 07:03 whose only jobs were `deploy`
  and `wait`: a rollout on an unchanged commit, one minute before the pipeline
  that did the work. The survey job cannot run on a schedule at all, so no
  variable would have made the row useful. A schedule belongs to the lane whose
  `kit:` job its description names, read against one catalog of the daily lanes:
  the lane keeps its own description, deletes a differently worded row naming
  one of its own jobs with one line naming the id, the description, the job and
  the gate variable (or `gate=none`), leaves another lane's row untouched,
  fails before deleting anything when a `kit:` job belongs to no lane, and
  leaves a row naming no `kit:` job alone. The dry run —
  `KIT_SCHEDULE_DRY_RUN=1` on the job, `--dry-run` from a checkout — prints
  those same lines and changes nothing.
- A nightly handoff outlasts a runtime rollout instead of dying inside it. Two
  of the three scheduled lanes — the steward's morning review and the
  janitor's — gave up after three `503`s in forty seconds and lost that
  morning's work to a fourteen-minute outage; the guardian's 06:00 run sat
  before it. A dispatch now makes six calls over 3:20–6:40 with each wait
  jittered inside its upper half, so the lanes do not retry in lockstep against
  one runtime. A handoff that still cannot reach it exits `75`
  (`EX_TEMPFAIL`), and `kit:janitor-review`, `kit:guardian-review` and
  `steward-review` retry that exit twice; a refusal such as `401`, `403`, `404`,
  including one met by the read that follows a failed dispatch, and a
  configuration error such as a missing `KIT_TOKEN_JANITOR` exit `1` and are
  never retried. Each attempt repeats the same read of the same session name,
  so a retry finds the earlier attempt's session rather than creating a second.
  Child projects pick the template up on their next `agency_ref` bump.
- The integration suite's relay gate passes when the live relay serves a
  revision the forge proves contains the pipeline's commit, so a merge that
  moved `main` past the pipeline is no longer read as a dead relay. It prints
  `relay ready: … (relay is serving a newer main commit …)` with both
  revisions, keeps waiting when the forge cannot answer, and
  `RELAY_STRICT_SHA=1` restores exact equality.
- The nightly integration suite no longer spends its whole gated deadline on a
  merge verdict that a `human::question` made unreachable: the poll that reads
  the label ends the wait on that read and names the label, the asker, and the
  time, instead of reporting a timeout. On an MR pipeline a planner's question
  is recorded as a skip, because images publish from `main` only and the
  pipeline runs the previous prompt.
- A group or project access token writing to an issue no longer starts a full
  default-branch pipeline, so nightly bookkeeping stops turning `main` red
  beside the maintenance schedule.
- The relay no longer posts a silent-wake note while the agent is still working:
  activity counts tool calls as well as assistant text, and the session status
  is read before a wake is called silent.
- The relay console's tamper test now tampers. It flips a ciphertext byte
  instead of rewriting the last two base64url characters, which for a one-byte
  value sometimes rewrote them to themselves, so roughly one run in 256 failed
  the suite for a test that had changed nothing. The test also asserts the
  tampered token differs from the sealed one before it expects the refusal.
- A wake that is genuinely silent is re-sent once instead of being reported
  after a single attempt, and the note names both attempts.
- A review deploy that never serves fails its own job. `deploy_review` went
  green when the manifest was applied and nothing answered, so a review
  environment could stand as successfully deployed while it answered
  `503 no available server`. The job now asks the preview it just deployed for
  `/health` at the commit it deployed and, when that never arrives, reds naming
  the host and the commit and saying the branch's code is not implicated.
  GitLab records no successful deployment for a preview that does not serve,
  and a wedged preview can still be stopped from its environment page.
- An `@bot-indexer` mention whose session fails while it is being created is
  recreated as an indexer session. The create recovery knew only the steward
  and operator create steps, so the fallback built a steward session under the
  indexer's conversation name.

[Unreleased]: https://gitlab.techtailors.net/slopkit/agency/-/compare/v0.2.1...main
[0.2.1]: https://gitlab.techtailors.net/slopkit/agency/-/compare/v0.2.0...v0.2.1
[0.2.0]: https://gitlab.techtailors.net/slopkit/agency/-/commits/v0.2.0
