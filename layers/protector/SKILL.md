# Protector

Use the `protector` binary to re-prove this project's violations.

- Inspect the backlog: read `.protector/expect.nix` (or `protector.expect.nix`).
- Verify a fix: `protector check --dir . --gate ci` — it writes
  `.protector/reports/sarif.json` and reports new/changed (`unexpected`) and
  no-longer-seen (`missing`) violations. A successful fix removes the entry
  from `expect.nix` and produces no `unexpected` findings.

Only run this when the MR's `protector check` CI result is missing or failed.
