# Phase 0 audit — 2026-11-28
Reviewed PR #2 at 8b7b38e9cff3dc74bda97abff4917ac3153b0567. Baseline audit is a separate review pass, not third-party certification. No merge/publish authorization.

## Findings and remediation
| ID | Severity | Finding | Disposition |
|---|---|---|---|
| A01 | High | Public readonly TS registry arrays/objects mutable in JS; could corrupt allowed profiles/defaults | Freeze arrays and profile entries; regression tests |
| A02 | High | Extra selection fields ignored, inherited/accessor inputs accepted; standalone frontend plan could ignore invalid backend/auth | Strict plain-data snapshot, allowlist keys, full selection validation; tests. This is not an execution sandbox |
| A03 | Medium | Coercion of non-string path segments and dialect inputs | Type and control-character validation; tests |
| A04 | High | CI checked only CLI privacy and lacked exact legacy tree gate | Guard all active manifests; Git tree and working tree verification before install |
| A05 | Medium | Mutable workflow action tags, no dependency audit gate | Pin verified v4 commit SHAs, npm audit high severity on active workspace |
| A06 | Medium | Incremental build could leave stale dist; generator-core package had no files allowlist; smoke bypassed installed bin | Clean before build, allowlist dist/README, test real POSIX installed bin and unsupported command |
| A07 | High | Main and development unprotected, no rulesets | Owner action required; connector has no ruleset write operation |
| A08 | High | Upstream redistribution rights and scope ownership incomplete | License evidence recorded; no release clearance |
| A09 | High (conditional) | Legacy tracked server/.env and application.yml contains literal base64 JWT signing secret and common default credential. Public history predates PR; actual deployment reuse unknown | Preserve exact baseline; never deploy legacy defaults; owner rotate/revoke any reused credentials and investigate history before deployment. Do not print values or rewrite history without approval |
| A10 | Medium | Earlier ADR prose implies Nest-only and universal compatibility; tenancy/auth runtime not implemented | Clarify precedence and Phase 1/2 gates; distinguish path planning from runtime support |
| A11 | Medium | External CLI versions, flags and compatibility unavailable/unverified | Release gate, no execution; candidate integrations only |

## ADR reconciliation
0001 compiler architecture: target-neutral IR, Nest reference, ADR 0007 expands languages; existing Phase 0 IR provisional. 0002 governance: guard private/unlicensed, branch settings still owner action. 0003 layout: native path planning only, external providers own paths; no writer. 0004 frontend: three frameworks, explicit frontend; 0005 optional CRUDForge only Angular, omitted provider native. 0006 enterprise: tenant ownership first-class, auth/tenant isolation required in first secure backend; federation explicit. 0007 backend: seven tuples, selection only; no fake non-Node paths. 0008 auth: jwt default only in plan; all modes need actual capability proof, no fallback. Future tenant/features configuration rejected by Phase 0 selector rather than ignored; Phase 1 must implement a versioned config schema separately. Historical proposal is not normative; newest ADR amendments govern.

## Verification boundary
Baseline Git tree SHA 640f551cb9dc4f1b3735befa7fbb2b0804cc11f1 equals legacy/nhipster at audited commit. main/development/legacy branch point to baseline 990eb23c46f2eb84ef3f7d6b8d260663b544f740. All active manifests private, no publish workflow. Prior CI passed, new head must pass again. No full legacy build, complete historical secret scan, legal certification, third-party CLI execution or generated runtime verification. Dependency audit covers active workspace only. CI results are recorded in PR after run. Do not merge until owner accepts remaining gates; don't publish.

## Phase 1 entry
See phase-1-implementation.md. Freeze Phase 0 scope. Phase 1 starts only after owner approval and baseline merge; no parser/generator scope creep here.

Branding note: the audited foundation was subsequently renamed Stackestra and later StackFoundry (ADR 0012); this report preserves the historical audit and original commit identifiers.
