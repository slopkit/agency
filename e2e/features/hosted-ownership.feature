Feature: Hosted account ownership
  The hosted console lists the accounts a signed-in GitHub user may manage,
  from the organization memberships GitHub reports. A refused membership read
  means "no more accounts"; a GitHub rate limit asks the person to try again.

  Scenario: An owner keeps the account from an earlier membership page when the next page is refused
    Given a hosted console signed in to GitHub as "bob" with id 77
    And the account "acme" with id 30 is waiting for approval
    And GitHub's membership listing names the organization "acme" with id 30
    And GitHub's membership listing has a next page
    And the next membership page is refused with 403
    When the owner asks the console which accounts they manage
    Then the console lists the account "acme" with tenant id "gh-30" as "pending"
    And the console's answer is recorded

  Scenario: A rate-limited membership read asks the person to try again
    Given a hosted console signed in to GitHub as "bob" with id 77
    And the account "acme" with id 30 is waiting for approval
    And GitHub's membership listing is rate limited with 403
    When the owner asks the console which accounts they manage
    Then the console answers that the service is unavailable
    And the console's answer is recorded

  Scenario: A hosted account answer keeps the console's origin rule and JSON reply headers
    Given a hosted console signed in to GitHub as "bob" with id 77
    When the owner posts a hosted account write from another origin, the trusted origin, a cross-site fetch and a same-origin fetch
    And the owner asks the console which accounts they manage
    Then the console refuses the other-origin writes as bad origin
    And the console lets the trusted-origin and same-origin writes past the origin check
    And each hosted account answer carries the JSON content type, no-store cache control and nosniff header

  Scenario: A membership answer that is not JSON counts as no organizations
    Given a hosted console signed in to GitHub as "bob" with id 77
    And the account "acme" with id 30 is waiting for approval
    And GitHub's membership listing answers with a body that is not JSON
    When the owner asks the console which accounts they manage
    Then the console lists no accounts
    And the console's answer is recorded
