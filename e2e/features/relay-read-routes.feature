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

  Scenario: A refused re-drive, an oversized body and a webhook without a project id answer their own replies
    Given a relay started with its webhook token and runtime token
    When a client posts a re-drive with an unknown field, oversized bodies to re-drive and operator start, and a webhook payload without a project id
    Then the refused re-drive answers 400 JSON naming the unknown field
    And each oversized body answers 413 JSON saying the body is too large
    And the webhook without a project id answers 500 without a content type saying the project id is missing

  Scenario: The GitHub App hook path is a connection hook when not hosted
    Given a relay started with its webhook token and runtime token
    When a client posts to the GitHub App hook path
    Then the GitHub App hook path answers not found without a content type

  Scenario: A hosted relay answers its closed paths and the App hook from their own routes
    Given a hosted relay started with its webhook token and runtime token
    When a client asks a hosted relay for its closed paths, the App hook, health and an unclaimed account route
    Then each closed path answers not found without a content type
    And a non-POST App hook answers not found without a content type
    And an unconfigured App hook delivery answers connection unavailable as plain text
    And the App hook with a trailing slash falls through to not found without a content type
    And an account route without a store falls through to not found without a content type
    And health answers plain text without a session gate
