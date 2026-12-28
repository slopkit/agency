Feature: Daily job dispatch failure
  A daily job's CLI entry point prints the failure line as the job's trace and
  exits with the dispatch code: 1 for a refusal, 75 for a handoff the runtime
  could not confirm, so the pipeline retries a night that failed undone.

  Scenario: A refused indexer dispatch fails the job with status 1 and only the refused line
    Given the indexer's runtime refuses every session request with status 403
    When the indexer daily job runs
    Then the job exits with status 1 naming the refused dispatch in its error output
    And the job's error output carries no stack trace and no summary line

  Scenario: An unconfirmed indexer dispatch exits 75 so the pipeline retries the job
    Given the indexer's runtime answers session creation with status 503 and reads back no session
    When the indexer daily job runs
    Then the job exits with status 75 naming the unconfirmed dispatch in its error output
    And the job's error output carries no stack trace and no summary line
