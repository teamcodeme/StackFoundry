# ADR 0002 — Release governance
Status: accepted.

Feature PRs go to development; releases require owner approval before main and npm publication. Product StackFoundry, proposed package @teamcodeme/stackfoundry. Workspace packages private, UNLICENSED pending audit. No publish workflow, npm token or registry mutation in Phase 0. Scope ownership, naming, licensing, package contents, dependency security and compatibility tests must be verified before enabling trusted publishing.

## Versioned branch amendment
ADR 0010 defines version-first working branches and semantic release targets while retaining development and main. A target prefix does not imply a release or permission to publish.
