Feature: Pipeline wake judges failed pipelines by their jobs
  A reviewer or tester changes-requested verdict is posted as a commit status on
  the merge request's commit. GitLab appends it to the pipeline, so the pipeline
  finishes failed while every job succeeded. The relay wakes a role only when a
  job failed or the job list could not be read.

  Scenario: A failed pipeline whose jobs all passed wakes no session
    Given a merge request "12" at "status::in-progress" with a failed pipeline whose jobs all passed
    When the relay receives the failed pipeline webhook for run "900"
    Then the relay woke no session
    And the relay log records the failed pipeline as "wake=false reason=no_failed_job"

  Scenario: A failed pipeline holding a failed job wakes the developer once
    Given a merge request "12" at "status::in-progress" with a failed pipeline holding a failed job
    When the relay receives the failed pipeline webhook for run "900"
    Then the relay woke the "developer" once
    And the relay log records the failed pipeline as "wake=true reason=ci_failed"

  Scenario: A failed pipeline whose job list cannot be read wakes the developer once
    Given a merge request "12" at "status::in-progress" with a failed pipeline whose job read fails
    When the relay receives the failed pipeline webhook for run "900"
    Then the relay woke the "developer" once
    And the relay log records the failed pipeline as "wake=true reason=ci_failed"
