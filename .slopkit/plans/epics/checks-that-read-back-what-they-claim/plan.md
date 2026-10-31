---
title: A check that cannot say 'nothing found' when it could not look
status: "status::draft"
kind: epic
spec: steward-green-nightly-that-fails
source_mr_iid: 99
split_from_mr_iid: 99
mr_iid: 105
---
Epic plan: `.slopkit/plans/epics/checks-that-read-back-what-they-claim/plan.md`. Size medium, split by risk: task A (stall report's filtered read + read-failure guard + `test-node` as a real need) ships without a relay deploy; task B (relay event log, push-sync logging, integration-timeout diagnostics, human-approval message) needs one deploy. Source spec !99, items 1-4; item 5 is recorded only.
