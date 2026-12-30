Feature: Rig supervisor admin calls
  The ops scripts reach the Rig supervisor's admin API through one client: it
  sends the admin bearer and a JSON body, writes a role's PAT into its token's
  bag, deletes stale sessions, and names a refused request with the status and
  the runtime's own words.

  Scenario: Minting a role child token writes its PAT into the token's bag
    Given a Rig admin runtime that mints tokens and accepts secret writes
    When rig-child-tokens mints the developer child token
    Then the runtime received the mint as the root token and the PAT written into the minted token's bag
    And the mint output carries the minted developer token

  Scenario: A refused token list names the request and the runtime's words
    Given a Rig admin runtime that refuses token listing with status 503
    When rig-child-tokens reports the token status
    Then the command exits with status 1 naming the refused request in its error output
    And the refused request's error line is recorded

  Scenario: A refused child mint names the token label and the runtime's words
    Given a Rig admin runtime that refuses token minting with status 403
    When rig-child-tokens mints the developer child token
    Then the command exits with status 1 naming the refused mint in its error output
    And the refused mint's error line is recorded

  Scenario: Stale Agency sessions are deleted on request and live ones kept
    Given a Rig admin runtime with one stale Agency session and one live role session
    When stale-agency-sessions runs with delete
    Then the stale session is deleted as the admin and the live session is kept
    And the stale session is listed and reported deleted
    And the stale session's listing line is recorded
