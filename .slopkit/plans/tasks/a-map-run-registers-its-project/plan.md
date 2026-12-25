---
title: A map run registers its project in the registry table
status: "status::draft"
kind: task
parent: indexer-guarantees-kept-in-code
spec: indexer-guarantees-without-a-code-home
source_mr_iid: 300
split_from_mr_iid: 300
mr_iid: 394
---
A project's map run writes its row into `shared/projects/index.md` on the flat wiki the mem service serves, with derived page path, summary from the page, run date; other rows stay byte-identical; the header states the row is a discovery aid and the map run writes it; a one-time backfill registers every existing page whose project the forge still knows and names skipped pages; the brief and skill stop asking the session to edit the table and the operator-skills mirror matches.
