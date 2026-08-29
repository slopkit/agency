# GitLab CE view overlay

Haml slots GitLab CE already calls with `render_if_exists`, plus an init
container that copies GitLab's `app/views` and then this tree on top.

| Slot | File |
|------|------|
| `shared/issuable/sidebar_weight` | design approval (plan status) |
| `projects/merge_requests/reports_tab` | Agents tab |
| `projects/merge_requests/reports_tab_pane` | notes + `kit:agent:*` job traces |

Do not use `tab_link_for :reports`. CE has no `reports_project_merge_request_path`.

## Apply

```bash
./scripts/kit-overlay-configmap.sh | kubectl apply -f -
```

Merge `helm-values.yaml` into the GitLab Helm values (`gitlab.webservice`).
Keep the merge-views image tag equal to the running webservice tag.

Restart webservice after changing overlay files and re-applying the ConfigMap.
