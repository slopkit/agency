---
title: An indexer page write runs its checks before it reaches the wiki
status: "status::draft"
kind: task
parent: indexer-guarantees-kept-in-code
spec: indexer-guarantees-without-a-code-home
source_mr_iid: 300
split_from_mr_iid: 300
mr_iid: 395
---
The indexer session's write tool parses `verify:` lines with the closed catalog and runs them in the session clone before forwarding to the mem service: a failing check refuses before commit naming the line and observed detail; a passing page writes and reports outcomes and count; dry-run project reports and writes, enforced refuses; unavailable is not a pass nor a refusal; timeout bounds a slow script; unknown operation returns the catalog's error; the indexer has no raw mem write, other roles unchanged; the brief stops repeating the grammar and the skill keeps the reader's reference.
