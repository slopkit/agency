Feature: Nightly report read retry
  A nightly report's GitLab read that times out or answers 429, 502, 503 or 504
  is attempted up to three times, with one trace line per retry. A read that
  recovers lets the report finish; a read that still fails names the call, the
  attempts and the last answer; a permanent answer fails after one attempt.

  Scenario: A hook read recovered after a 503 leaves the delivery report green
    Given a GitLab group "slopkit" lists only its project "slopkit/agency"
    And the hooks of "slopkit/agency" answer 503 once
    When the delivery report runs
    Then the delivery report exits with status 0
    And the delivery report trace has 1 retry line
    And the delivery report retry line 1 names "list hooks of 102" at attempt 1 with a wait of about 2 seconds
    And the delivery report read the hooks of "slopkit/agency" 2 times
    And the delivery report output is recorded

  Scenario: A hook read that always answers 503 is counted unread after three attempts
    Given a GitLab group "slopkit" lists only its project "slopkit/agency"
    And the hooks of "slopkit/agency" answer 503 every time
    When the delivery report runs
    Then the delivery report exits with status 0
    And the delivery report trace has 2 retry lines
    And the delivery report retry line 2 names "list hooks of 102" at attempt 2 with a wait of about 8 seconds
    And the delivery report trace names "unread hooks: list hooks of 102: 503"
    And the delivery report trace names "(after 3 attempts)"
    And the delivery report read the hooks of "slopkit/agency" 3 times
    And the delivery report output is recorded

  Scenario: A group listing that always answers 503 fails after three attempts and asks no project
    Given a GitLab group "slopkit" lists only its project "slopkit/agency"
    And the group project listing answers 503 every time
    When the delivery report runs
    Then the delivery report exits with status 1
    And the delivery report trace has 2 retry lines
    And the delivery report retry line 1 names "list slopkit projects" at attempt 1 with a wait of about 2 seconds
    And the delivery report retry line 2 names "list slopkit projects" at attempt 2 with a wait of about 8 seconds
    And the delivery report output names "list slopkit projects: 503"
    And the delivery report output names "(after 3 attempts)"
    And the delivery report read the group listing 3 times
    And the delivery report read the hooks of "slopkit/agency" 0 times
    And the delivery report output is recorded

  Scenario: A group listing answered with 404 fails after one attempt
    Given a GitLab group "slopkit" lists only its project "slopkit/agency"
    And the group project listing answers 404 every time
    When the delivery report runs
    Then the delivery report exits with status 1
    And the delivery report trace has 0 retry lines
    And the delivery report output names "list slopkit projects: 404"
    And the delivery report read the group listing 1 time
    And the delivery report read the hooks of "slopkit/agency" 0 times
    And the delivery report trace carries no GitLab token
