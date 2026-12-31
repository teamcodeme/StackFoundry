# ADR 0089: Go services on Kubernetes

- Status: Accepted
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0029](0029-kubernetes-helm.md), [0030](0030-standby-cluster-loss.md), [0078](0078-native-go-backend.md)

## Context

With `deployment.kubernetes: true`, a project gets a hardened Helm chart. The chart describes an image, its settings and who may
talk to whom. Little of that depends on the language of the service.

## Decision

1. **One chart for every language.** Go services get the files of ADR 0029 and ADR 0030, from the same templates. Two values
   come from the `Stack` of the language: the command of the migration Job (`/app/api migrate`) and the user of the image.
2. **The user is the one the image was built for.** Pods of Go services run as 65532, the `nonroot` user of the distroless image.
   A test compares the chart with the `USER` line of the Dockerfile.
3. **Every plain setting in the chart is one that the service reads.** A test compares the two, so a setting cannot be renamed in
   one place only.
4. **The secret stores work the same way**: `kubernetes`, `vault`, `aws-secrets-manager`, `gcp-secret-manager` and `azure-key-vault`.

## Security (STRIDE)

The threats and controls are those of ADR 0029. What differs for Go:

| Threat | Risk | Control |
|---|---|---|
| Tampering | A changed program in a running container | Read-only root file system; the program belongs to root and the service runs as 65532 |
| Information disclosure | Secrets read through a shell in the container | The image has no shell and no other program |
| Elevation of privilege | A process that gains rights | No capabilities, no privilege escalation, Pod Security `restricted` |

## Disaster recovery

The cluster-loss drill of ADR 0030 runs for the Go service too: delete the cluster, build it again from Git, restore the encrypted
dump and check the service.

## Not covered

- Object storage on Kubernetes, which the configuration refuses for every language.
- Gateway topologies and tenant databases with Go services, which Go does not have yet.

## Testing

`tests/cli/kubernetes.test.mjs` checks the chart of the fixture `go-kube-store` (cache, NATS, gRPC, metrics and traces). The CI job
`generated-kubernetes` lints it, checks it against the Kubernetes schemas, deploys it to kind and runs the cluster-loss drill.
