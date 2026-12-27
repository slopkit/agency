Feature: Steward daily review
  The daily steward job starts the day's session and follows it while the
  page is missing. Its trace is what a person reads when the day's review
  did not land.

  Scenario: A failed daily session is replaced once in the same night
    Given the steward's daily page is missing and its session fails before its first turn
    When the steward daily job follows the missing page
    Then the trace names one replacement with its new session id and no prompt
    And no secret from the session's environment appears in the trace
    And the job exits with status 0 without failing the pipeline

  Scenario: A refused daily recovery prompt fails the job with the provider's answer
    Given the steward's daily page is missing and the recovery prompt is refused for insufficient balance
    When the steward daily job follows the missing page across a longer watch
    Then the trace names the refused recovery prompt with the provider's answer
    And the job exits with status 1 naming the provider's answer
