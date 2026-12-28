Feature: Project webhook registration
  The relay's webhook registration script points a GitLab project's webhook at
  the relay. When a job names another project with --project-id, that project
  gets the hook rather than the job's own CI_PROJECT_ID.

  Scenario: A space-separated --project-id registers the hook on that project
    Given a GitLab server with no webhooks on project "42"
    When ensure-webhook runs with "--project-id 42" and CI_PROJECT_ID "7"
    Then the webhook is created on project "42" with the relay URL and secret
    And the command exits with status 0
    And the command reports the created webhook id "7"

  Scenario: An empty inline --project-id falls back to CI_PROJECT_ID
    Given a GitLab server with no webhooks on project "7"
    When ensure-webhook runs with "--project-id=" and CI_PROJECT_ID "7"
    Then the webhook is created on project "7" with the relay URL and secret
    And the command exits with status 0
    And the command reports the created webhook id "7"
