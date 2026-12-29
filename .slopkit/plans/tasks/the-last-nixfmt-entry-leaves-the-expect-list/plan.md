---
title: The last Nix formatting entry leaves the expect list
status: "status::draft"
kind: task
spec: guardian-last-nixfmt-entry-leaves-the-expect-list
source_mr_iid: 455
split_from_mr_iid: 455
mr_iid: 456
---
**Outcome:** `agents/agency-scaffolder/default.nix` holds the layout the protector stack's nixfmt produces, its single `nixfmt/nixfmt` entry is deleted from `.protector/expect.nix`, and the violations list is empty, so the protector check runs on a tree with no formatting suppressions and the scaffolder composes the same layers as today.

**Plan:** [.slopkit/plans/tasks/the-last-nixfmt-entry-leaves-the-expect-list/plan.md](../../blob/main/.slopkit/plans/tasks/the-last-nixfmt-entry-leaves-the-expect-list/plan.md) (on this MR's branch until merged).

**Problem:** `.protector/expect.nix` holds one `nixfmt/nixfmt` entry on the scaffolder module, whose two-element `agent.compose` list sits on one line while every other role module puts each layer on its own line. The suppression keeps protector from going green on a clean tree and adds layout churn to every edit.

**What changes:** the module is formatted with the pinned nixfmt (1.5.0), the entry is deleted by hand leaving an empty `violations` list, and no pin, generated protector file or other role file is touched.
