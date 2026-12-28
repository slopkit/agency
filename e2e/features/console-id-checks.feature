Feature: Console id checks
  The console API takes positive integer project and merge-request ids and
  refuses every other value with the handler's own message, whether the id
  arrives in the query or the JSON body, before it asks the forge.

  Scenario: A task read refuses a zero, negative or non-numeric id
    Given a console signed in on a project
    When the owner asks for a task with a non-positive project id or iid
    Then the console refuses each task read saying the id is required
    And the console never reads a forge task

  Scenario: A task diff refuses a non-positive id
    Given a console signed in on a project
    When the owner asks for a task diff with a non-positive id
    Then the console refuses each task diff saying both ids are required

  Scenario: A comment and a task action refuse a non-positive id
    Given a console signed in on a project
    When the owner posts a task comment and a task action with a non-positive id
    Then the console refuses the comment and the action saying the id is required
    And the console never posts or acts on the forge

  Scenario: A spec listing keeps only positive project ids
    Given a console signed in on a project
    When the owner asks for specs of projects "8,0,-3,nope" and of a zero single project
    Then the console lists specs for project 8 only and refuses the zero selection
