Feature: Pipeline scope line
  Every default-branch pipeline prints one line naming whether the integration
  half ran or was skipped. A dot-prefixed template file counts as a code path,
  the way GitLab's `changes:` rule counts it.

  Scenario: A push touching only a dot-prefixed template file expects integration tests
    Given a pipeline push changed only "templates/child/.gitlab-ci.yml"
    When the pipeline scope report runs
    Then the report line says integration was expected with "1" code path
    And the job exits with status 0

  Scenario: A docs-only push skips integration tests
    Given a pipeline push changed only "docs/checks.md"
    When the pipeline scope report runs
    Then the report line says integration was skipped in "1" file
    And the job exits with status 0
