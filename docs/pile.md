# Agency on Pile

SlopKit Pile is a server for git, Threads, Checks and packages, where people and agents take one piece of work through the Stages of a Workflow. It starts the agents itself, holds the state and checks every right. So on Pile there is no relay, no `status::*` label and no webhook: Agency is a Workflow, the agents that own its Stages, and an image for Rig for each of them.

GitLab and GitHub work as before. Nothing here changes them.

## Set it up

Pile needs a Rig (`[rig]` in its `docs/server.md`), and its token for that Rig has to allow the five images: `rig token mint … --agent agency-pile-planner --agent agency-pile-developer --agent agency-pile-reviewer --agent agency-pile-tester --agent agency-pile-documenter`. The images of a token cannot be changed later. That token also carries the key of the model, because a session gets only what its token has: `rig token secrets set <id> DEEPSEEK_API_KEY < key`, or the key of the model you choose. A session that was started before does not get it; start another Thread.

If your Rust projects share compiled work through [mbx](https://mbx.en.dev), give the token a second secret, `MBX_CACHE_TOKEN`, that may only read that cache. Every role gets it, and the project's dev environment has to use it. Rig has to let the five images reach the cache when its address is private. Everything else works without it.

```sh
pile login https://pile.example.com
scripts/pile-install.sh --org acme            # --model openrouter/… for another one
```

This makes the agents `planner`, `developer`, `reviewer`, `tester` and `documenter`, and saves [agency.ts](../templates/pile/agency.ts) as `.pile/agency.ts` in the Organisation's `pile-settings`. A Workflow `agency` that another file there has already stays as it is. Agents of the same name that are there already stay as they are, except two kinds, which move to the image of their role: those that a new Organisation of Pile begins with, on an image that has only the role's name, and those on `agency-pile`, the one image of the first version. Their next Turn in a Thread then starts a new session, which clones again. By hand it is the same: make five agents with the host `{"host":"rig","agent":"agency-pile-<role>"}` and copy the file.

Choose the workflow `Agency` when you start a Thread, or make it what a repository's Threads start with. A repository that needs other Stages keeps its own `.pile/agency.ts`: the nearest one counts.

## The Stages

| Stage | Owner | On GitLab | Sends back to |
|---|---|---|---|
| Plan | `planner` | `draft`, until `ready` | |
| Build | `developer` | `in-progress`, `changes-requested` | |
| Review | `reviewer` | `ready-for-review`, until `approved` | Build |
| Test | `tester` | `testing`, until `testing-done` | Build |
| Docs | `documenter` | `documenting`, until `documented` | |
| Docs review | `reviewer` | `documented`, until `deploy-approved` | Docs |
| Land | Pile itself | `mr_merge` | Build, for a conflict or a failed Check |

Build, Review, Test, the two Stages of the docs and Land are one loop, and what goes back begins at Build. Docs and Docs review are a loop of their own inside of it.

## What is different from GitLab

| | GitLab | Pile |
|---|---|---|
| A role | An image with its own token | An agent in Pile with its own image, `agency-pile-<role>`, that has the tools and the skills of its Stages alone. Pile gives each Turn its token. Each agent has a session of its own in each Thread |
| Its lane | The tool refuses a status that is not the role's | Pile takes a verdict only for the agent's own Stage. That a reviewer pushes nothing, and that nobody skips a Stage with `move_on` or `edit_workflow`, are instructions and no walls. What must never be skipped belongs in a Repo Rule: a required Check, or a person's approval |
| Handoff | Notes and two blocks in the description | The Outcome of the Stage in at most three sentences, what is `open` in short lines, and files for plans and findings |
| Plan | A file under `.slopkit/plans/` on the branch | The file `plan.md` in the Thread. It never lands |
| Rounds | 10 for the whole merge request since a person's last answer | 10 from Build to Land, 5 for Docs and its review. Then a person allows more |
| A failed Check | The relay wakes an agent, which may restart a job with `mr_restart_job` | Pile calls the developer when a required one fails, who reads its Failure Report before the output. Nobody waits for Checks |
| Cost | $1 a run | The limits in Pile's settings, for each Thread |
| A person's stop | `status::blocked` | Settling the Thread; opening it again goes on. A message can also interrupt an agent |
| Large work | The scaffolder splits it into epics and tasks | The planner starts further Threads, and its Stage can wait for them |
| Several repositories | One merge request each | One Thread |
| Approval | None | None, unless a Repo Rule wants a person's |
| Evidence | Pictures in a note | Artifacts of the Thread |

## What is not there

- **Memory.** The group wiki belongs to the roles on GitLab. In Pile an agent finds earlier work with `search_threads` and the reason for a line with `line_origin`.
- **The operator, the steward and the indexer.** They work on Agency's own GitLab sessions and wiki.
- **The guardian and the janitor** as roles. A Schedule in a repository's `.pile/main.ts` starts the same work as an ordinary Thread:

  ```ts
  import { cron, on } from "@slopkit/crank";
  import { open } from "@slopkit/crank/pile";

  export const protector = on(cron("0 5 * * 1-5")).step({
    fix: open({
      title: "Fix one group of findings that Protector expects",
      message: "Choose the group in .protector/expect.nix whose fault would hurt users most, fix its cause and remove its entries. Never add one.",
      workflow: "agency",
    }),
  });
  ```

- **A common interface for GitLab, GitHub and Pile.** None of Agency's own programs runs for a Thread in Pile, so there is nothing that would call it.

## Changing it

`layers/pile-client` is the program `pile` for the agents' shell, without server and runner, from Pile's public package `pile-client`. When the agents need a newer one, run `packaging/client.sh` in slopkit/pile and take over the version and the hash that it prints.

The words an agent reads are in two layers. `layers/pile-stages` has one skill for each kind of Stage, and an image composes those of its role. `layers/pile-roles` has what all roles read: `AGENTS.md`, and in `shared/` Agency's own skills with GitLab's words replaced; after a change in `src/skills` run `node scripts/sync-pile-skills.ts`. A test fails when you forget it, or when a word of the GitLab lane gets in.

`scripts/test-pile.sh <pile> <rig>` runs the whole workflow on a local Pile and Rig, from a request over two reviews that send the work back to landed code. The model is played, so it shows that the parts fit and nothing about how well a real model follows the skills.
