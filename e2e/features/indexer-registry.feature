Feature: Project registry written by the map run and the backfill
  `shared/projects/index.md` maps a project's slug to its knowledge page so a
  cross-project role can find it. The map run writes its own row on every
  invocation, and a one-time backfill registers the pages that already exist.

  Scenario: A map run writes its project's row and leaves another project's row alone
    Given a flat wiki that holds a hand-spaced row for "slopkit/other" and an index page for "slopkit/agency"
    When the map job runs for "slopkit/agency" at commit "aaaa1111"
    Then the registry page has a row for "slopkit/agency" with its page lead as summary and today's date
    And the hand-spaced row for "slopkit/other" is unchanged byte for byte
    And every page path in the registry opens in the wiki
    And the map pages and the registry row landed in one commit

  Scenario: An unchanged commit restores a missing row and then commits nothing
    Given a flat wiki that has been mapped for "slopkit/agency" at commit "aaaa1111" and then had that project's registry row removed
    When the map job runs for "slopkit/agency" at commit "aaaa1111"
    Then the registry page has a row for "slopkit/agency"
    And the map job reports the row was restored in one commit
    When the map job runs again for "slopkit/agency" at commit "aaaa1111"
    Then the map job commits nothing and the wiki tree stays clean

  Scenario: A project with no page gets an empty summary until its page exists
    Given a flat wiki with no page for "slopkit/fresh"
    When the map job runs for "slopkit/fresh" at commit "cccc3333"
    Then the registry page has a row for "slopkit/fresh" with an empty summary and today's date
    And the registry header says the row is a discovery aid and the map run writes the table
    When "slopkit/fresh" gets a page whose lead contains a pipe and a soft line break
    And the map job runs for "slopkit/fresh" at commit "cccc3333"
    Then the registry page has a row for "slopkit/fresh" whose summary is "Fresh project uses `a | b` and a story that spans two lines."

  Scenario: The backfill names skipped pages and writes nothing on a dry run
    Given a flat wiki with live pages, a dead page and a loose root file and a forge listing them
    When the registry backfill runs without --apply
    Then the backfill names the pages it would write and the pages it skips
    And the registry page does not exist in the wiki

  Scenario: The backfill registers every resolvable page in one commit, then commits nothing
    Given a flat wiki with live pages, a dead page and a loose root file and a forge listing them
    When the registry backfill runs with --apply
    Then the registry page has one row per live page whose path opens
    And the dead page and loose file are named as skipped
    And the backfill committed once
    When the registry backfill runs with --apply again
    Then the backfill commits nothing and reports every row unchanged

  Scenario: A slug matching two live projects is named and gets no row
    Given a flat wiki with a page whose slug matches two live projects and a forge listing both
    When the registry backfill runs with --apply
    Then the backfill names the ambiguous slug with both candidates and registers no row for it

  Scenario: A forge listing failure exits non-zero and registers nothing
    Given a flat wiki with a live page for "slopkit/agency" and a forge listing that answers 500
    When the registry backfill runs with --apply
    Then the backfill exits non-zero naming the listing error and registers nothing
