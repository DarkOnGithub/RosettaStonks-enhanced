# Changelog

## Unreleased

- Add passive Foundations request diagnostics, session-only timing summaries,
  manual activity estimates, and JSON/CSV export.
- Fix popup sizing and grid placement to keep controls and diagnostics visible.
- Add a current-lesson activity catalog with opt-in timing payload changes,
  at-most-one `path_score` per activity when enabled, and per-lesson counters.

## v3.0.4

Fixing a serialization bug in chrome-based browsers.

## v3.0.3

Fixing a bug causing fluency builder not to add time anymore. The backend server
of rosetta stone now relies on the `origin` header.
