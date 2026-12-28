Feature: Plan backfill failure report
  The plan link backfill names a branch lookup that failed with the forge's
  own message, not the error's class name, and still exits non-zero.

  Scenario: A failed branch lookup is named without the error class
    Given a plan "demo" whose branch lookup is refused with status 500
    When the plan link backfill runs
    Then the backfill names the failed lookup without the error class prefix
    And the backfill exits with status 1
