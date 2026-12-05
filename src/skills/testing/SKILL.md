---
name: testing
description: Verify work against plans after preview deploy or when preview envs are disabled. Use to request fixes, or to hand the MR to the documentation step.
---

# Testing

1. Read the full plan chain (spec/epic/task) under `.slopkit/`. Verify each acceptance criterion in the MR description on the preview; when a criterion cannot be exercised, say which one and what was checked instead. Flag a `Proof` entry that claims something the preview does not show.
2. If previews exist, verify on the preview environment (`status::testing`).
3. When the work has a UI or preview URL: **REQUIRED SUB-SKILL:**
   `browser-testing-with-devtools`. Use its procedure (real browser, DOM,
   console, network). Drive the browser with **agent-browser** (already on this
   agent). Do not install Chrome DevTools MCP, do not attach to a daily Chrome
   profile, and stay inside `AGENT_BROWSER_ALLOWED_DOMAINS`.
4. **Hunt scenarios.** When the project has a Hunt suite (a `hunt.toml`), use
   the `hunt` skill for the behaviour check. Read the suite's README and
   `hunt.toml` for how it reaches an environment, and point that variable at
   the preview.

   - Run the existing Scenarios against the preview before judging the change.
     A failure the MR caused is a `changes-requested` finding with the failing
     Scenario, Step, and error.
   - **Explore before writing.** Run `hunt explore` with the Steps you intend
     to use; `?` means the Step does not exist yet. Do not write a Scenario you
     have not seen pass.
   - When the MR adds or changes user-visible behaviour — UI, a server or API
     response, or any other change a person experiences — add or update the
     Scenario that proves it. Reuse the project's Steps (`hunt steps`) and
     write one parameterized Step only when nothing fits. Keep the product's
     own words; never put selectors, URLs, or SQL in a Step name.
   - Run `hunt run` once to write a new Snapshot, read the screenshot and the
     `git diff` of `__snapshots__/*.snap`, then run `hunt run --ci`. Never edit
     a `.snap` file by hand and never update a Snapshot you have not read.
   - A new Scenario belongs in the MR. Commit the Feature, Step definitions,
     `hunt.toml` changes, and the `.snap` files with `git_push_branch` (paths
     relative to the repository root; omit `branch` for this MR). If the
     product is wrong, keep the Scenario and set `changes-requested` so the
     developer fixes the product; the Scenario is the proof it passes after.
5. **Publish scenario screenshots.** For any change that affects the
   experience — a UI, a server-rendered result, or a flow a reviewer should see
   — publish the run's Scenario screenshots as an MR comment. `hunt run` writes
   them under `.hunt/runs/<run>/<scenario>/screens/` and records them in
   `.hunt/runs/<run>/screens.json`. Read that file and pass the screens worth
   reviewing to `mr_comment`:

   ```json
   {
     "body": "Preview: <url> — verified with `hunt run`.",
     "images": [
       { "path": ".hunt/runs/<run>/pricing/screens/pricing.png",
         "caption": "Trial expiry · Pricing · trial expired" }
     ]
   }
   ```

   Use the Scenario, Screen, and Screen State in the caption. Do not attach
   every screen of a large suite: attach the screens the MR changed or the ones
   that prove the acceptance criteria. If the project configures Hunt's hosted
   server, `hunt upload` also gives a Run Overview link; the attached
   screenshots are what a person reads, so the review does not depend on it.
6. **UI design gate.** You are the human in the UI loop — no human is available
   in this automated flow — so the design decision is yours. When the work has a
   UI or preview URL, run `impeccable critique` (and `audit`) against the
   preview in `agent-browser`, then compare the result to `PRODUCT.md`/
   `DESIGN.md` and the plan. If the UI is not up to that standard,
   `mr_set_status` → `status::changes-requested` with specific **mandatory**
   comments naming what to fix. The developer fixes and returns. Only a passing
   UI goes on to `testing-done`.
7. On failures, `mr_set_status` → `status::changes-requested` (Developer must
   re-enter review afterward).
8. On success, `mr_set_status` → `status::testing-done`. That hands the MR to
   the documenter, and the reviewer's documentation pass follows; you do not
   deploy-approve a code MR. A `kit::docs` MR is already documentation and has no
   documenting step, so it goes `testing` → `deploy-approved` from you. Never
   approve an MR yourself.
9. If a question only a person can answer blocks the verification, call
   `mr_ask_human` — do not invent the answer and do not merge over the question.
10. You cannot set `status::approved` (that is Reviewer-only). Round budget is 10
    since the last human answer or `blocked`.
