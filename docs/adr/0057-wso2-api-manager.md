# ADR 0057: WSO2 API Manager project from the contract

- Status: Accepted
- Date: 2026-12-26
- Phase: P5 (go-duck parity gap: WSO2 and discovery)

## Context

Teams that run WSO2 API Manager publish APIs through its gateway and Developer Portal (subscriptions, application
keys, analytics). Writing the WSO2 API definition by hand drifts from the generated contract on the first schema
change. go-duck lists WSO2 among its gateway targets. Service discovery inside StackFoundry is already covered by
Compose and Kubernetes DNS (ADRs 0028, 0029), so the missing piece is the external API manager.

## Decision

`integrations.apiManager: wso2` (default off) generates an apictl project (API Manager 4.x format) in
`infrastructure/wso2/`:

- `api.generated.yaml` (apictl `api.yaml`): the API `<Project>API` 1.0.0 at context `/<project>`. One operation per contract operation (health
  probes stay off the gateway). Operations the API serves without a token get `authType: None`; all others need an
  application token (`Application & Application User`). https only, schema validation on, CORS with the API's own
  origins and no credentials, lifecycle `CREATED`, visibility `PRIVATE`.
- `swagger.generated.yaml` (`Definitions/swagger.yaml`): the same OpenAPI 3.0.3 document as `packages/contracts/openapi`, built from the same
  object, so the two cannot differ.
- `deployment-environments.generated.yaml`: the `Default` gateway.
- `import.generated.sh`: `apictl import api --update --rotate-revision --preserve-provider=false` from a temporary folder that lays the generated files out under apictl's file names, with a params file
  written at run time from `WSO2_ENV`, `WSO2_BACKEND_URL` and `WSO2_GATEWAY`. The backend origin is never stored in the
  project; the script refuses anything but an https origin and plain environment names.
- `README.md` (shared): import steps, the Key Manager and header settings, and recovery.

Refused in gateway topologies for now (they already have their own gateway).

## Security (STRIDE)

| Threat | Control |
|---|---|
| Spoofing | The gateway validates tokens from the registered Key Manager (Keycloak or OIDC); the API validates the same token again. |
| Tampering | Schema validation at the gateway; the API keeps its own DTO validation. Backend must be https. |
| Repudiation | Gateway analytics plus the API's audit log with the token subject. |
| Information disclosure | Imported as `PRIVATE` and `CREATED`: nothing is public until someone publishes it. No backend URL or secret in the files. |
| Denial of service | Gateway throttling tiers on top of the API's own rate limits. |
| Elevation of privilege | The gateway never replaces RBAC, tenant or row policies: the README requires forwarding the token (`remove_outbound_auth_header = false`). |

## Disaster recovery

The project is regenerated from the schema. Each import is a new revision, so a bad import is undone by deploying
the previous revision. API Manager's own database (subscriptions, applications, keys) follows WSO2's backup
procedure; the API's data stays covered by `disaster-recovery/`.

## Consequences

- One command publishes the generated API to WSO2, and every regeneration keeps the definition in step.
- Discovery-based gateways (Kubernetes label discovery) and WSO2 in topologies are follow-ups.
