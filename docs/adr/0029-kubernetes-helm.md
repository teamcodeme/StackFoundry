# ADR 0029 — Kubernetes: a hardened Helm chart, kind checks and secret stores (Phase 5, part 3)

Status: proposed, 2026-12-17 (Phase 5). Builds on ADRs 0013, 0014, 0021 and 0028. Closes issue #40 (observability is
tracked separately in Phase 5).

## Context
Phase 5 must deploy single applications and gateway topologies to Kubernetes with NetworkPolicies, Pod Security and
secret stores, and prove it in CI on a kind cluster with smoke tests (roadmap exit criterion). The security baseline
(ADR 0013) applies: hardening is the default and cannot be switched off silently.

## Decision
1. **One chart per project, generic templates.** `deployment.kubernetes: true` generates `deploy/helm/<project>/`. A
   JDL `deployment { deploymentType kubernetes }` alone is refused with a hint: the config decides how secrets are
   delivered, so Kubernetes is switched on there. The templates are the same for every project; the generated
   `values.yaml` lists the components: `api` (and `web` when full-stack) for a single application, `gateway` and one
   `<service>-api` per service for a gateway topology. Services of a topology get no chart of their own. The chart
   directory is a generator-owned tree: environment values live in the operator's own file, passed with `-f`.
2. **Pod Security `restricted`, enforced.** `deploy/kubernetes/namespace.generated.yaml` labels the namespace. Every
   pod runs as a numeric non-root UID (Node.js 1000, Go 65532, nginx 101) with a read-only root file system, no capabilities, no
   privilege escalation, RuntimeDefault seccomp, no service account token and no service links; writable `/tmp` only.
3. **Default-deny NetworkPolicies.** Everything in the namespace is denied in both directions; the chart then allows
   DNS, the ingress controller namespace to the entry component, each caller to its upstreams (web to api, gateway
   to every service), each API to its own database and cache peers, and APIs that verify tokens to the identity
   provider on 443 (`0.0.0.0/0` minus private ranges and link-local, so cloud metadata stays unreachable). Database
   and cache peers are values, so a managed database is an `ipBlock`.
4. **Secrets never in values.** Each API reads `<component>-secrets`; only the migration Job (and the tenant
   provisioner) reads `<component>-migrate-secrets` with the schema owner role. With `security.secrets.provider`
   `kubernetes` the operator creates them; with `vault`, `aws-secrets-manager`, `gcp-secret-manager` or
   `azure-key-vault` the chart renders External Secrets Operator `ExternalSecret`s from a configured
   (Cluster)SecretStore, the migration one as a hook with a lower weight so it exists before the Job. Secret store
   providers now need `deployment.kubernetes` (they are delivered through it), and high security on Kubernetes still
   needs a secret store, not `env`.
5. **Migrations before the rollout.** A `pre-install,pre-upgrade` hook Job runs the generated migrator with the owner
   role; a failure fails the release and the running version keeps serving.
6. **Safe defaults that fail loudly.** Image tags are required and `latest` is refused; an enabled ingress needs a
   host and a TLS secret; External Secrets need a store name. Deployments roll with `maxUnavailable: 0`, have startup,
   liveness and readiness probes, resource requests and limits, topology spread and a PodDisruptionBudget; an HPA is
   available per component.
7. **Proof on kind.** `deploy/kind/up.generated.sh up|check|down` creates a two-node kind cluster, builds and loads
   the images, starts throwaway in-cluster databases (and caches) under the same Pod Security and NetworkPolicy rules
   with random per-run secrets, installs the chart and checks it: the gateway smoke test (topology) or health, auth
   and 404 checks (single application), a pod outside the release is denied, and the entry component cannot reach a
   database. The generated project gets `.github/workflows/kubernetes.generated.yml` (lint, render, kubeconform,
   refusal checks, kind deploy); StackFoundry's own CI job `generated-kubernetes` runs it for `micro-store` and the
   new fixture `kube-store` (React full-stack with a Valkey cache). Tool downloads are pinned and checksum-verified.

## Consequences
- Capabilities `deployment.kubernetes` and `security.secrets.{kubernetes,vault,aws-secrets-manager,
  gcp-secret-manager,azure-key-vault}` are supported for `native-nestjs`.
- The kind databases are for tests only; production uses a managed or operated PostgreSQL with TLS, backups and PITR.
  Standby, multi-region and cluster-loss recovery are the next part (#41).
- Metrics, tracing and dashboards are not in this part; they follow in Phase 5 with the observability work.

## Threats (STRIDE)
| Threat | Control |
| --- | --- |
| Spoofing a service inside the cluster | NetworkPolicies allow only named callers; every API verifies tokens itself |
| Tampering with images | Required, explicit tags; `latest` refused; registry configurable; read-only root file system |
| Repudiation | API audit log unchanged; Helm release history; migration Job logs |
| Information disclosure | No secrets in values or ConfigMaps; owner role only in the migration Job; no service account tokens; metadata endpoint excluded from egress |
| Denial of service | Requests and limits, PDBs, probes, HPA option, gateway rate limits |
| Elevation of privilege | Pod Security `restricted` enforced; no capabilities; no privilege escalation; non-root UIDs |
