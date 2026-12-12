# ADR 0013 — High security and disaster recovery for every generated application

Status: accepted by the product owner, 2026-12-12. Amends ADRs 0006 and 0008.

## Decision
Every application StackFoundry generates is secure by default at a high level and ships with a disaster recovery
plan: encrypted, offsite, immutable backups; restore tooling (including per-tenant restore); RPO/RTO targets;
scheduled restore drills; and runbooks. These are core requirements, not optional feature packs.

- `security.level` defaults to `high`. Weakening a control needs `level: standard` plus
  `acceptReducedSecurity: true`.
- `disasterRecovery` cannot be switched off; backups are always encrypted; tiers set RPO/RTO and overrides may only
  tighten them; the critical tier needs a standby.
- The capability registry lists `security.*` and `dr.*` for every project, so no provider can claim readiness
  without them. External providers are wrapped by a StackFoundry hardening and backup layer.
- Each roadmap phase carries the security and DR exit criteria for what it ships.

Details: [security and disaster recovery](../architecture/security-and-disaster-recovery.md).

## Consequences
P2 grows: the first generated backend must already include the security baseline, PostgreSQL backups with
point-in-time recovery, restore scripts, a restore drill job and runbooks. Generated projects become heavier but
safe to run; teams that need less must say so explicitly in their config.
