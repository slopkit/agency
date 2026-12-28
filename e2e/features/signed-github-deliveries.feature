Feature: Signed GitHub deliveries
  The stored GitHub connection hook and the hosted GitHub App hook read a
  signed delivery the same way: an oversized body is refused as too large, a
  bad signature is unauthorized plain text, a signed body that is not JSON is
  refused, and a valid delivery reaches the connection's handler unchanged.

  Scenario: A stored GitHub connection refuses bad deliveries and passes a signed one on
    Given a relay with a stored GitHub connection
    When a client sends oversized, wrongly signed, unparsable and signed GitHub deliveries to the connection
    Then the connection refuses an oversized delivery as too large without a content type
    And the connection refuses a bad signature as unauthorized plain text
    And the connection refuses a signed body that is not JSON without a content type
    And a signed delivery reaches the connection handler with its body intact

  Scenario: The hosted GitHub App hook refuses the same bad deliveries
    Given a hosted relay with its GitHub App configured
    When a client sends unsigned, wrongly signed, unparsable and oversized GitHub deliveries to the App hook
    Then the App hook refuses an unsigned and a wrongly signed delivery as unauthorized plain text
    And the App hook refuses a signed body that is not JSON without a content type
    And the App hook refuses an oversized delivery as too large without a content type
