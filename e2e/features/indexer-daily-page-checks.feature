Feature: Indexer daily page checks
  The daily indexer job creates the day's session with the project's check
  state: a project named as enforced refuses a failing page check before the
  wiki write, and any other project reports the outcome and still writes.

  Scenario: A project named as enforced creates an indexer session that refuses a failing check
    Given the indexer's daily session does not exist yet
    When the indexer daily job runs with the enforced projects list "slopkit/agency"
    Then the created indexer session carries the check state "enforced"
    And the session's brief points at the indexer skill's checks and the checked write tool
    And the job exits with status 0 and names the created session

  Scenario: A project left off the enforced list creates an indexer session in dry run
    Given the indexer's daily session does not exist yet
    When the indexer daily job runs with the enforced projects list ""
    Then the created indexer session carries the check state "dry-run"
    And the job exits with status 0 and names the created session
