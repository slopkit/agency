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

## Apply

```bash
./scripts/kit-overlay-configmap.sh | kubectl apply -f -
```

Merge `helm-values.yaml` into the GitLab Helm values (`gitlab.webservice`).
Keep the merge-views image tag equal to the running webservice tag.

Restart webservice after changing overlay files and re-applying the ConfigMap.
