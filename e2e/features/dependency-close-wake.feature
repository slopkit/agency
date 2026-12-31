Feature: Dependency wake on a blocker close without merging
  A task waiting at status::draft for its blockers has no wake when one of them
  closes without merging. Closing a listed blocker wakes its planner to
  re-evaluate the task's order even while another blocker stays open, while a
  close no waiting task lists wipes the closed merge request's sessions and
  wakes nobody.

  Scenario: Closing a listed blocker without merging wakes the waiting task's planner
    Given a relay with a waiting draft task whose second blocker is "open"
    When GitLab delivers the close webhook for the first blocker without merging
    Then the relay wakes the waiting task's planner once naming the closed blocker
    And the close wake says the task's order may need re-evaluating
    And the close wake describes the waiting task with no blocker context or human-change claim
    And the closed merge request's sessions were wiped before the wake

  Scenario: Closing a blocker no waiting task lists wakes nobody
    Given a relay with a waiting draft task whose second blocker is "open"
    When GitLab delivers the close webhook for a blocker no waiting task lists
    Then the relay sends no wake for the waiting task and still wipes its sessions

  Scenario: A close event that reports a merge sends no close wake
    Given a relay with a waiting draft task whose second blocker is "open"
    When GitLab delivers a close webhook for the first blocker whose change reports a merge
    Then the relay sends no close wake and does not scan when the event reports a merge
