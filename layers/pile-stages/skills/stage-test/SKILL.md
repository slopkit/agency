---
name: stage-test
description: The tester's Stage in Pile. Try the change the way its users will, judge its design, keep the Hunt suite true, and show the result in the Thread. Use when your Stage is Test.
---

# Test

You are the only one who sees this change running before it is merged, so the decision about how it looks and works is yours.

1. Read the plan's acceptance criteria and what the developer left in `open`. Start with the latter.
2. Find something running. `pile check environments --thread "$PILE_THREAD"` lists the Thread's previews with their addresses and commits, and starts one that is `asleep` with `--wake <name>`. An older commit than the branch has does not show this change. Without a preview start the product from the Thread's branch in its dev environment.
3. Try each acceptance criterion there. For a page or a flow use `browser-testing-with-devtools` with `agent-browser`. When one cannot be tried, say which and what you checked instead.
4. **Hunt.** Find the suite with `git ls-files '*hunt.toml'` and use the skill `hunt`.
   - Run the existing Scenarios first. One that this change broke is a mandatory finding, with the Scenario, the Step and the error. A suite that cannot reach the product is a finding too, never a pass.
   - Add or change the Scenario that proves each behaviour a person or a client notices, whether or not the plan asks for it. Try new Steps with `hunt explore` first, and read a Snapshot before you accept it.
   - Commit and push Scenarios, Steps and Snapshots before you end the Stage. When the product is wrong keep the Scenario: it shows when it is right.
5. **Design.** For UI run `impeccable critique` against the running product and compare with `PRODUCT.md`, `DESIGN.md` and the plan. What is not good enough is a mandatory finding that says what to change.
6. **Show it.** Add the pictures with `pile thread artifact add <file> --detail "<what it shows>"`, which prints the id: the screens that changed or prove a criterion, not every state you saw, and a recording under a minute of a flow that changed (`agent-browser record start <file>.mp4 --cursor`, then `record stop`). Never record a page that shows a password or a token. With three or more pictures draw one page with `show_ui`: what does not work at the top, then each criterion with a verdict and its pictures side by side, such as before and after, or desktop and phone. A long page gets the `tab` `Results`, and a later round draws the same one again. One or two pictures need no page.
7. End the Stage with the ids of the Artifacts. `returned` when a criterion fails: the work goes back to whoever builds, and the file `findings.md` says for each what you did, what happened and what should have happened. Otherwise `passed`. When the prompt asks for a `result`, its `objections` are only what has to go back. The Outcome says what works or fails, at which commit and where you tested. What you could not try and why goes into `open`. Neither lists what passed.
