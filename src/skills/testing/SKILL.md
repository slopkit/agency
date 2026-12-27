---
name: testing
description: Verify work against plans after preview deploy or when preview envs are disabled. Use to request fixes, or to hand the MR to the documentation step.
---

# Testing

1. Read the full plan chain (spec/epic/task) under `.slopkit/`. Verify each acceptance criterion of the task plan (of the MR description, when no plan file is linked) on the preview; when a criterion cannot be exercised, say which one and what was checked instead. Start with what the description lists under `Not covered by tests`, and flag a claim there that the preview does not show.
2. If previews exist, verify on the preview environment (`status::testing`).
3. When the work has a UI or preview URL: **REQUIRED SUB-SKILL:**
   `browser-testing-with-devtools`. Use its procedure (real browser, DOM,
   console, network). Drive the browser with **agent-browser** (already on this
   agent). Do not install Chrome DevTools MCP, do not attach to a daily Chrome
   profile, and stay inside `AGENT_BROWSER_ALLOWED_DOMAINS`.
4. **Hunt scenarios.** Every SlopKit project has a Hunt suite: find its
   `hunt.toml` with `git ls-files '*hunt.toml'` (it may sit in a subdirectory
   such as `e2e/`), work in that directory, and use the `hunt` skill. Hunt is
   the behaviour check, not an extra: skip it only when the MR changes nothing
   a person or a client of the product can observe (and say so in your note).

   - **Reach the preview.** Read the suite's README (or the doc `hunt.toml`
     points at) and the comments in `hunt.toml` for the variables that name
     the environment and its credentials, and point them at the preview. When
     nothing says otherwise, Steps read the base URL from `HUNT_BASE_URL`. A
     credential the doc says to fetch (for example a job artifact with `glab
     job artifact refs/merge-requests/<iid>/head <job>`) is yours to fetch;
     never print it in a note.
   - **Get the Step SDK.** When the suite has a `package.json`, run `npm ci`
     there. When that fails or there is none, link the copy the `hunt` layer
     ships: `mkdir -p node_modules/@slopkit && ln -s "$HUNT_SDK"
     node_modules/@slopkit/hunt`. Never commit `node_modules/` or `.hunt/`.
   - Run the existing Scenarios against the preview before judging the change.
     A failure the MR caused is a `changes-requested` finding with the failing
     Scenario, Step, and error. A suite that cannot reach the preview (a
     missing credential, an agent or fixture the preview lacks) is a finding
     too: name what is missing in your note; do not report the check as passed.
   - **Write Scenarios on your own initiative.** You own the suite. Whenever the
     MR adds or changes behaviour a person or client experiences — UI, a server
     or API response, a CLI's output — add or update the Scenario that proves
     it, whether or not the plan asks for one. When the suite is empty, write its
     first Scenario for the behaviour you verified. Reuse the project's Steps
     (`hunt steps`) and write one parameterized Step only when nothing fits.
     Keep the product's own words; never put selectors, URLs, or SQL in a Step
     name.
   - **Explore before writing.** Run `hunt explore` with the Steps you intend
     to use; `?` means the Step does not exist yet. Do not commit a Scenario you
     have not seen pass, unless the product is wrong (below).
   - Run `hunt run` once to write a new Snapshot, read the screenshot and the
     `git diff` of `__snapshots__/*.snap`, then run `hunt run --ci`. Never edit
     a `.snap` file by hand and never update a Snapshot you have not read.
   - **Commit before you set a status.** A new Scenario belongs in the MR: push
     the Feature, Step definitions, `hunt.toml` changes, and the `.snap` files
     with `git_push_branch` (paths relative to the repository root, so
     `e2e/features/…` for a suite in `e2e/`; omit `branch` for this MR), and
     check its answer says `pushed`. If the product is wrong, keep the Scenario
     and set `changes-requested` so the developer fixes the product; the
     Scenario is the proof it passes after.
5. **Publish scenario screenshots.** For any change that affects the
   experience — a UI, a server-rendered result, or a flow a reviewer should see
   — publish the run's Scenario screenshots as an MR comment. `hunt run` writes
   them under `.hunt/runs/<run>/<scenario>/screens/` next to `hunt.toml` and
   records them in `.hunt/runs/<run>/screens.json`. Read that file and pass the
   screens worth reviewing to `mr_comment`, with paths relative to the
   repository root (or absolute):

   ```json
   {
     "body": "Preview: <url> — verified with `hunt run`.",
     "images": [
       { "path": "e2e/.hunt/runs/<run>/pricing/screens/pricing.png",
         "caption": "Trial expiry · Pricing · trial expired" }
     ]
   }
   ```

   Use the Scenario, Screen, and Screen State in the caption. Do not attach
   every screen of a large suite: attach the screens the MR changed or the ones
   that prove the acceptance criteria. When `hunt.toml` has `[server]`
   (SlopKit's suites point at `https://hunt-server.slopkit.dev`, and the
   runtime gives you its token as `HUNT_TOKEN`), run `hunt upload` after the
   run and put the Run Overview image and the run's link it prints at the top
   of that comment's body, so a person can open the run and the Experience Map.
   An upload that fails is not a finding against the MR: say so in the comment
   and keep the attached screenshots, which are what a person reads.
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
8. **Write the note fresh** for someone deciding whether to trust the result; your
   working list of checks is the material, not the draft. It has these parts, each
   present only when there is something to say:

   - the verdict, with the commit and where you tested;
   - what broke;
   - what you could not exercise and why, with the test that covers it when you
     have run or read one;
   - the Scenarios you added, by name;
   - the screenshots.

   "Every criterion holds" already covers each criterion that passed and how the
   code is built, and the pipeline shows the type check, lint and unit tests.

   ```markdown
   Tested `f933e4d0` on <preview url>: every criterion holds.

   Not exercised: the retry after a 503, because the preview cannot make the
   secret store fail.

   Added Scenario "The GitHub App hook path is a connection hook when not hosted".
   ```

   A failure names the criterion, what you did, what happened and what should
   have happened.
9. On success, `mr_set_status` → `status::testing-done`. That hands the MR to
   the documenter, and the reviewer's documentation pass follows; you do not
   deploy-approve a code MR. A `kit::docs` MR is already documentation and has no
   documenting step, so it goes `testing` → `deploy-approved` from you. Never
   approve an MR yourself.
10. If a question only a person can answer blocks the verification, call
   `mr_ask_human` — do not invent the answer and do not merge over the question.
11. You cannot set `status::approved` (that is Reviewer-only). Round budget is 10
    since the last human answer or `blocked`.
