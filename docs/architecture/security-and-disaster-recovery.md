# Security and disaster recovery for every generated application

Status: accepted requirement (ADR 0013, product owner direction 2026-12-12). Applies to every application
StackFoundry generates, on every backend and frontend provider, from P2 onwards. A generator that cannot meet it
for a capability must say so through the capability registry (`NK5101`); it must never generate a weaker
application silently.

## 1. High security by default

The default `security.level` is `high`. Lowering any control requires `security.level: standard` **and**
`security.acceptReducedSecurity: true` in `stackfoundry.config.yaml`, so every reduction is visible in review.

| Area | Baseline in every generated application |
|---|---|
| Identity | Selected auth profile (JWT, Keycloak, OIDC, session) with issuer/audience/expiry/signature checks; short-lived access tokens, rotating refresh tokens; Argon2id for any stored password |
| Authorisation | Deny by default; endpoint, row (owner) and field policies from the IR and `security.policies` (ADR 0021); only `open` actions are public; tenant membership verified server-side; platform permissions only from the platform role; policy simulation and audit history for administrators |
| Input and output | Validation generated from IR constraints; parameterised queries only; output encoding; size and pagination limits on every list endpoint |
| Transport | TLS required outside local development; HSTS; secure cookies; CORS limited to `security.cors.origins` (no wildcard) |
| Abuse | Rate limiting and request size limits on (`security.rateLimiting`); account lockout/backoff on auth endpoints |
| Data | Encryption at rest for databases, backups and object storage (`security.encryptionAtRest`); least-privilege database users per service; no secrets in images, logs or config maps |
| Secrets | Read at runtime from `security.secrets.provider` (env for local, Kubernetes secrets, Vault or a cloud secret manager); `high` on Kubernetes refuses plain env secrets; rotation documented in the runbook |
| Audit | Security-relevant events and data changes written to an append-only audit log (`security.auditLog`), tenant-scoped, with actor and request id |
| Supply chain | Pinned dependencies, lockfiles, `npm audit`/language equivalents in generated CI, SBOM and provenance for images, non-root minimal containers, read-only filesystems where possible |
| Headers and errors | Security headers (CSP, X-Content-Type-Options, frame-ancestors), generic error responses, no stack traces in production |
| Verification | Generated security tests: authn/authz matrix, tenant-escape attempts, input validation, rate limits; OWASP ASVS level 2 as the target checklist |

## 2. Disaster recovery plan, always

`disasterRecovery` cannot be disabled. Every generated application ships with:

| Element | What is generated |
|---|---|
| Recovery targets | RPO and RTO from the tier (`critical` 5m / 30m, `standard` 1h / 4h, `basic` 24h / 24h); overrides may only tighten them |
| Backups | Scheduled, **always encrypted**, retained `retentionDays` (minimum 7); point-in-time recovery for PostgreSQL (WAL archiving) and MongoDB (oplog) where enabled; offsite copy and immutable (object-lock) storage on by default and required under `high` security |
| Restore tooling | Scripts/jobs to restore the whole system, a single database, and (multi-tenant) a single tenant without touching others |
| Restore drills | Scheduled (`weekly`/`monthly`/`quarterly`) automated restore into an isolated environment that checks data integrity and measures the achieved RPO/RTO; failures alert |
| Migrations | Pre-migration backup and a tested rollback path for every migration plan (P3); destructive changes still need approval |
| Standby | `none`, `warm` or `hot` standby; the `critical` tier requires one |
| Runbooks | In the generated project, `disaster-recovery/runbooks/` (backup verification, full restore, tenant restore, region or cluster loss, ransomware response, incident communication) and `security/runbooks/` (credential/key rotation, incident response); each with owners, RPO/RTO and commands. Full layout in [generated-source-layout.md](generated-source-layout.md) |
| Observability | Backup success/age, replication lag and drill results exported as metrics with alerts |

## 3. How it is enforced

- **Config:** `security` and `disasterRecovery` sections with secure defaults; contradictions are config errors
  (`NK5002`), e.g. weakening without acceptance, a looser RPO than the tier, critical tier without standby, or
  backups that are not offsite and immutable under `high` security.
- **Capabilities:** every project requires `security.*` and `dr.*` capabilities; the registry records which phase
  delivers them per provider. External providers (GO-DUCK, JHipster) are wrapped by StackFoundry's own hardening
  and backup layer, because they do not provide all of it themselves.
- **Roadmap gates:** each phase's exit criteria include the security and DR items for what it ships
  ([roadmap](../roadmap.md#security-and-disaster-recovery-in-every-phase)).
