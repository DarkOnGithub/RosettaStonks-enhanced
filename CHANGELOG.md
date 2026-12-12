# Changelog

## Unreleased

- Add passive Foundations request diagnostics, session-only timing summaries,
  manual activity estimates, and JSON/CSV export.
- Fix popup sizing and grid placement to keep controls and diagnostics visible.
- Add a Foundations-only activity dashboard with cumulative targets, recorded
  totals, planned additions, and explicit preparation and validation.
- Fix Foundations validation to save activity completion as well as question
  scores, without adding time again or requiring a second pass.
- Verify activity timing against fresh, scoped server records while distributing
  remaining time through native exercise saves; reallocate only an uncredited
  remainder after failed or uncertain writes without immediate retries or double
  credit.
- Respect the eight-minute per-delta limit and conservative 32-minute
  per-preparation cap, with at most one modified aggregate request per new
  exercise save and no bulk front-loading or extra artificial POSTs.
- Include canonical activity scope, tab provenance, truncation warnings, and
  retained timing checks in version-2 JSON exports.

## v3.0.4

Fixing a serialization bug in chrome-based browsers.

## v3.0.3

Fixing a bug causing fluency builder not to add time anymore. The backend server
of rosetta stone now relies on the `origin` header.
