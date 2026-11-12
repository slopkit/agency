# GitLab CE view overlay

Haml slots GitLab CE already calls with `render_if_exists`, plus an init
container that copies GitLab's `app/views` and then this tree on top.

| Slot | File |
|------|------|
| `shared/issuable/sidebar_weight` | design approval (plan status) |
| `projects/merge_requests/reports_tab` | Agents tab |
| `projects/merge_requests/reports_tab_pane` | notes + historical `kit:agent:*` job traces (agents now run on workers) |

Do not use `tab_link_for :reports`, `data-toggle: tabvue`, or `data-action: reports`.
CE has no `reports_project_merge_request_path`, and GitLab's tab JS lazy-loads the
Reports Vue app for that action (Firefox then errors on `file:///`). The Agents
tab is a hash link; `kit-ui.js` shows `#kit-agents` itself.

## Scripts

`app/views/kit/_boot.html.haml` inlines two classic scripts, in this order, once
per request behind `@kit_ui_booted`:

1. `kit-logic.js` holds the pane's rules: the `status::*` table, the status read,
   page classification, the human action table, the agent job-name test, and the
   diffs reset. It publishes one global, `window.__kitLogic`, and reaches no DOM,
   network, or page state, because a sandbox with only a `window` evaluates it.
2. `kit-ui.js` reads that global and mounts the panes. When the global is
   missing it logs one named error and mounts nothing.

A pure rule belongs in `kit-logic.js`. `src/overlay/shipped-rules.test.ts`
evaluates the file GitLab inlines, so the suite asserts the script a deployed
GitLab runs rather than a TypeScript copy of it. The same test reads the partial
and fails when the two scripts are inlined in the other order, when it names a
file that is not in this tree, and when a third file starts reading the global.

## Apply

```bash
./scripts/kit-overlay-configmap.sh | kubectl apply -f -
```

Merge `helm-values.yaml` into the GitLab Helm values (`gitlab.webservice`).
Keep the merge-views image tag equal to the running webservice tag.

Restart webservice after changing overlay files and re-applying the ConfigMap.
