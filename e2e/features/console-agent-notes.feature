Feature: Console conversation
  The console marks a note as an agent's when its author is an agent
  identity, so a reader can tell an agent's reply from a person's.

  Scenario: A note from an agent username with capitals, digits and hyphens is marked as an agent's
    Given a console task on a GitLab project
    And a note on the task by "Bot-Reviewer-2"
    And a note on the task by "bot-developer"
    And a note on the task by "wsosnowski"
    When the owner opens the task in the console
    Then the console marks the note by "Bot-Reviewer-2" as an agent's
    And the console marks the note by "bot-developer" as an agent's
    And the console leaves the note by "wsosnowski" as a person's
    And the console's task answer is recorded

  Scenario: A bot username outside the identity catalogue shows no role in the console
    Given a console task on a GitLab project
    And a note on the task by "bot-unknown"
    And a note on the task by "bot-debugger"
    And a note on the task by "bot-operator"
    When the owner opens the task in the console
    Then the console shows no role for the note by "bot-unknown"
    And the console shows the role "debugger" for the note by "bot-debugger"
    And the console shows the role "operator" for the note by "bot-operator"
    And the console's task answer is recorded
