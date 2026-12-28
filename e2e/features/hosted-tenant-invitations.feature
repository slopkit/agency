Feature: Hosted tenant invitations
  The tenants command invites a GitHub account to the hosted relay, naming
  its account id and optionally the SlopKit runtime that serves it.

  Scenario: An unknown runtime is refused when the flags are space-separated
    Given the hosted runtimes offer "shared"
    When tenants invite runs for "bob" with "--runtime slopkit-other --id 42"
    Then the invite command exits with status 2
    And the invite error names runtime "slopkit-other" as not offered

  Scenario: An unknown runtime is refused when the flags use the inline spelling
    Given the hosted runtimes offer "shared"
    When tenants invite runs for "bob" with "--runtime=slopkit-other --id=42"
    Then the invite command exits with status 2
    And the invite error names runtime "slopkit-other" as not offered

  Scenario: A malformed --runtime before --id reports the missing --id
    Given the hosted runtimes offer "shared"
    When tenants invite runs for "bob" with "--runtime --id 42"
    Then the invite command exits with status 2
    And the invite error asks for the missing --id
