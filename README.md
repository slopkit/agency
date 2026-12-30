# Agency

[![AI:X, written by AI](https://img.shields.io/badge/AI-EXECUTE-grey?style=flat&logoSize=auto&labelColor=13171f)](https://wito.dev/blog/my-ai-philosophy)

Agency runs a team of coding agents on GitLab merge requests: they plan, write, review, test and document a change, and merge it when the pipeline is green.

[![Agency: agents that work your merge requests](https://agency.slopkit.dev/og-image.png)](https://agency.slopkit.dev/)

Each merge request moves through a status state machine: Scaffolder, Planner, Developer, Reviewer, Tester, Documenter, then Reviewer again. A merge needs `status::deploy-approved` and a green pipeline. When an agent needs a person, it asks a question on the merge request and waits for the reply.

Agency has two parts:

- `relay/`, the webhook acceptor (`kit-relay`). It turns GitLab webhooks into named [Rig](https://github.com/slopkit/rig) sessions that run the agents with [Flue](https://www.npmjs.com/package/@flue/cli), and serves the operator console. It is deployed from [`deploy.nix`](deploy.nix).
- `templates/gitlab-ci/agentic.yml`, the CI template a project includes to sync `.slopkit/` into issues and merge requests.

## Enrol a project

1. Add `.slopkit/config.ts`. [`templates/child/.slopkit/config.ts`](templates/child/.slopkit/config.ts) turns every agent on.
2. Include the template in `.gitlab-ci.yml`:

   ```yaml
   include:
     - project: "slopkit/agency"
       ref: "main"
       file: "/templates/gitlab-ci/agentic.yml"
   ```

3. Set the CI/CD variables: an API key for the model provider (for example `DEEPSEEK_API_KEY`), `GITLAB_TOKEN`, and `KIT_WEBHOOK_URL` pointing at your relay's `/hooks/gitlab`.

Push, then add a spec under `.slopkit/specs/` or mention `@bot-scaffolder` on a merge request.

## Develop

Requires Node 26 or newer. `devenv shell` provides it.

```console
$ npm ci
$ npm test
$ npm run check:types
```

## Release to npm

`@slopkit/agency` is published to npmjs.org. To release:

1. Bump `version` in `package.json` and add the version's section to `CHANGELOG.md`.
2. Merge to main.
3. Start the manual `npm-publish` job on that main pipeline.

The job runs `scripts/ci-publish-npm.sh`. It builds the tarball with `npm run build:npm` into `dist/npm`. Each module ships as JavaScript, with its TypeScript source next to it for the types. The job skips a version that npmjs.org already has. It needs the protected `NPM_TOKEN` variable, which holds an npm token with write access to `@slopkit`.

Plain Node can import the library entry points (`/tools`, `/gitlab`, `/memory`, `/config`, `/db` and the rest). The agent modules (`/agents/*`, `/runtime`) import their skills as Markdown, so only Flue's bundler can load them.

## Documentation

- [docs/guide.md](docs/guide.md): agent roles and statuses, the operator session, session control, dispatch, role images and the repository layout.
- [relay/README.md](relay/README.md): the acceptor's routes, auth, secrets and wake markers.
- [docs/rig-child-tokens.md](docs/rig-child-tokens.md): per-role Rig tokens whose secret bags hold the PATs, and how to roll them out.
- [docs/pile.md](docs/pile.md): the same roles as Stages of a Workflow in SlopKit Pile, without the relay.
- [docs/checks.md](docs/checks.md): what each check covers.
- [docs/architecture/](docs/architecture/README.md): dispatch, preflight, the MR lanes and group memory.
- [AGENTS.md](AGENTS.md): the rules the agents follow.

## Status

Pre-alpha.

## License

[EUPL-1.2](LICENSE)
