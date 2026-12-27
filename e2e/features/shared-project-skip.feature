Feature: Nightly group sweeps
  The hook refresh and the delivery report work on the group's own projects.
  A project another namespace shares into the group is named and skipped,
  while a 403 on a project the group owns still fails the refresh and is
  still counted unread.

  Scenario: The hook refresh skips a project shared into the group and refreshes the group's own project
    Given a GitLab group "slopkit" lists its project "slopkit/agency" beside the shared project "wsosnowski/life-butler"
    When the hook refresh job runs
    Then the hook refresh trace is recorded
    And the webhook of "slopkit/agency" was refreshed
    And the shared project "wsosnowski/life-butler" was never asked about
    And the job exits with status 0

  Scenario: The hook refresh dry run lists only the group's own projects
    Given a GitLab group "slopkit" lists its project "slopkit/agency" beside the shared project "wsosnowski/life-butler"
    When the hook refresh dry run runs
    Then the hook refresh trace is recorded
    And the shared project "wsosnowski/life-butler" was never asked about
    And the job exits with status 0

  Scenario: The hook refresh still fails on a 403 for a project inside the group
    Given a GitLab group "slopkit" lists its project "slopkit/agency" beside the shared project "wsosnowski/life-butler"
    And the hooks of "slopkit/agency" answer 403
    When the hook refresh job runs
    Then the hook refresh trace is recorded
    And the shared project "wsosnowski/life-butler" was never asked about
    And the job exits with status 1

  Scenario: The delivery report skips a shared project without counting it unread
    Given a GitLab group "slopkit" lists its project "slopkit/agency" beside the shared project "wsosnowski/life-butler"
    When the delivery report job runs
    Then the delivery report trace is recorded
    And the shared project "wsosnowski/life-butler" was never asked about
    And the job exits with status 0

  Scenario: The delivery report still counts a group project whose hooks answer 403 as unread
    Given a GitLab group "slopkit" lists its project "slopkit/agency" beside the shared project "wsosnowski/life-butler"
    And the hooks of "slopkit/agency" answer 403
    When the delivery report job runs
    Then the delivery report trace is recorded
    And the shared project "wsosnowski/life-butler" was never asked about
    And the job exits with status 0
