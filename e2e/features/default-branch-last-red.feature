Feature: Default-branch last red
  The nightly default-branch report names a failed pipeline only when one of
  its jobs failed. A reviewer or tester verdict posted as a commit status turns
  a green run's pipeline red without failing a job, so the report looks past
  that pipeline for an older real red.

  Scenario: A red pipeline whose jobs all passed is skipped for the older failed job
    Given the default branch's failed push pipeline "17411" has jobs that all passed
    And the default branch's failed push pipeline "17410" has a failed job "test-node"
    When the default-branch report runs
    Then the report line names last-red "17410" on job "test-node"
    And the report read the jobs of "17411" and "17410"

  Scenario: A failed push pipeline whose jobs cannot be read stops the walk as unknown
    Given the default branch's failed push pipeline "17411" has jobs that all passed
    And the default branch's failed push pipeline "17410" has an unreadable job list
    And the default branch's failed push pipeline "17409" has a failed job "test-node"
    When the default-branch report runs
    Then the report line names last-red "17410" unknown
    And the report did not read the jobs of "17409"

  Scenario: No failed push pipeline with a failed job prints last-red none
    Given the default branch's failed push pipeline "17411" has jobs that all skipped
    And the default branch's failed push pipeline "17410" has jobs that all passed
    When the default-branch report runs
    Then the report line says last-red is none

  Scenario: The report pages past five clean failed pipelines to name the sixth
    Given the default branch's failed push pipeline "17411" has jobs that all passed
    And the default branch's failed push pipeline "17410" has jobs that all passed
    And the default branch's failed push pipeline "17409" has jobs that all passed
    And the default branch's failed push pipeline "17408" has jobs that all passed
    And the default branch's failed push pipeline "17407" has jobs that all passed
    And the default branch's failed push pipeline "17406" has a failed job "test-node"
    When the default-branch report runs
    Then the report line names last-red "17406" on job "test-node"
    And the report read the jobs of "17406" last
