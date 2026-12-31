// Agency's way of working as a Workflow for Threads in Pile. See docs/pile.md.
import { agent, agents } from "@slopkit/crank";
import { thread } from "@slopkit/crank/pile";

const who = agents("planner", "developer", "reviewer", "tester", "documenter");

export default thread("Agency", "Plan, build, review, test, bring the docs up to date, land.")
  .step({ plan: agent(who.planner, {
    goal: "The Outcome holds a plan with acceptance criteria that fits one thread, and nothing in it waits for an answer.",
    how: "Use the skill `stage-plan`.",
  }) })
  // A step that says no sends the work back to the first one of its rounds.
  // So does a Check that fails, or a conflict, when the Thread is to land.
  .rounds(10, (round) => round
    .step({ build: agent(who.developer, {
      goal: "The plan is built and pushed, its own checks pass, and every mandatory finding is answered.",
      how: "Use the skill `stage-build`.",
    }) })
    .step({ review: agent(who.reviewer, {
      goal: "The code has no open mandatory finding.",
      how: "Use the skill `stage-review`. This is the pass over the code.",
    }) })
    .step({ test: agent(who.tester, {
      goal: "Every acceptance criterion was tried the way a user would, and an artifact shows what changed on a screen.",
      how: "Use the skill `stage-test`.",
    }) })
    .rounds(5, (again) => again
      .step({ docs: agent(who.documenter, {
        goal: "No page in these repositories is false because of this change, and the changelog says what users notice.",
        how: "Use the skill `stage-docs`.",
      }) })
      .step({ docsReview: agent(who.reviewer, {
        goal: "The added documentation is true and needed.",
        how: "Use the skill `stage-review`. This is the pass over the documentation only.",
      }) }))
    .land());
