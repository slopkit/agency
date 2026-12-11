# Agency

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

## Documentation

- [docs/guide.md](docs/guide.md): agent roles and statuses, the operator session, session control, dispatch, role images and the repository layout.
- [relay/README.md](relay/README.md): the acceptor's routes, auth, secrets and wake markers.
- [docs/checks.md](docs/checks.md): what each check covers.
- [AGENTS.md](AGENTS.md): the rules the agents follow.

## Status

Pre-alpha.

## License

[EUPL-1.2](LICENSE)
