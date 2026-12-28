Feature: Console failed forge read
  The console logs a forge read that failed with the error's own message,
  not its class name, and still answers the person with the read failure.

  Scenario: A failed task read logs the forge error without its class name
    Given a console task on a GitLab project
    And GitLab refuses the task read with status 500
    When the owner opens the task in the console
    Then the console answers the forge read failure
    And the console logs the failed task read without the error class prefix
