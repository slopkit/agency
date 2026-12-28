Feature: Caught value text
  A caught value reaches a log or answer as its own text: an Error contributes
  its message, and anything else thrown is rendered as itself rather than
  "undefined".

  Scenario: A memory repo lookup refused with a non-Error value is logged as that value
    Given a GitHub connection whose memory repo lookup is refused with "gateway said no"
    When the relay builds the connection's environment
    Then the connection log names the failed memory repo lookup with "gateway said no"
    And the connection environment carries no memory group
