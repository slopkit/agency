Feature: Relay read routes
  The relay answers a probe, CI's two webhook-token routes, the console and the
  operator prefix. Each request gets its own status, headers and body, and the
  read routes answer before the console and the webhook.

  Scenario: Each read route answers with its own status, headers and body
    Given a relay started with its webhook token and runtime token
    When a client asks the relay for health, events, re-drive, the console and the operator prefix
    Then health answers plain text without a session gate
    And the events read and re-drive hold the webhook token and answer JSON
    And the console keeps its no-store and nosniff headers
    And an unknown operator path answers 401 before any 404 and its 404 JSON after auth
    And a path nobody claims answers not found without a content type
    And a refused webhook answers unauthorized as plain text

  Scenario: The GitHub App hook path is a connection hook when not hosted
    Given a relay started with its webhook token and runtime token
    When a client posts to the GitHub App hook path
    Then the GitHub App hook path answers not found without a content type
