Feature: Dependency wake on a blocker merge
  A task left at status::draft for its blockers has no wake when they merge.
  Merging its last listed blocker wakes its planner once, naming the blocker and
  carrying the waiting task's own context, even though the planner's newest note
  is its waiting comment. A merge that leaves another blocker unmerged wakes
  nobody.

  Scenario: Merging the last listed blocker wakes the waiting task's planner
    Given a relay with a waiting draft task whose second blocker is "merged"
    When GitLab delivers the merge webhook for the first blocker
    Then the relay wakes the waiting task's planner once naming the merged blocker
    And the wake describes the waiting task with its own context and no human-change claim

  Scenario: Merging one blocker while another stays open wakes nobody
    Given a relay with a waiting draft task whose second blocker is "open"
    When GitLab delivers the merge webhook for the first blocker
    Then the relay sends no wake for the waiting task
