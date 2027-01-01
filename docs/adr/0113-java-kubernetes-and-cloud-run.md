# ADR 0113: Java services on Kubernetes and Google Cloud Run

- Status: Accepted
- Date: 2027-01-01
- Phase: P5
- Extends: [ADR 0029](0029-kubernetes-helm.md), [0067](0067-google-cloud-run.md), [0089](0089-go-kubernetes.md), [0090](0090-go-cloud-run.md), [0100](0100-native-java-backend.md)

## Context

The Helm chart and the files for Google Cloud Run describe a container image, its settings and who may talk to whom. Since ADR 0089
and 0090 the few values that depend on the language come from its `Stack`. Java services refused both targets.

## Decision

1. **The same files for every language.** Java services get the chart, the kind setup, the cluster-loss drill, the Cloud Run
   service, its migration job, the deploy script and the runbooks from the templates of ADR 0029 and 0067. What is their own: the
   command of the migration job (`java -jar /app/api.jar migrate`), user 65532, and how to trust a certificate authority of your own.
2. **A Java service gets 768 MB, the others 512 MB.** The heap may use 60% of the container (it was 75%). Classes, compiled code,
   threads and network buffers need about 200 MB more, whatever the load. With 512 MB and a full heap, the service reached the limit
   of the container; the kernel would then end it without a word. With 768 MB, 100 MB stay free.
3. **Log lines carry `severity`** on Cloud Run, from the generated definition of the service, as in the other languages.
4. **AWS Lambda is still refused**, by its own name. It needs an adapter for each language.

## Security (STRIDE)

The threats and controls are those of ADR 0029 and 0067. What differs for Java:

| Threat | Risk | Control |
|---|---|---|
| Tampering | A changed program in a running container | Read-only root file system; program and libraries belong to root and the service runs as 65532 |
| Tampering | Libraries that unpack native code to run it | They can only write to `/tmp`, a volume of the pod that ends with it |
| Information disclosure | Secrets read through a shell in the container | The image has no shell |
| Denial of service | A heap that grows past the container | 60% of the memory at most; the program ends on `OutOfMemoryError` and is started again |

## Disaster recovery

The cluster-loss drill of ADR 0030 runs for the Java service too. `disaster-recovery/runbooks/serverless-recovery.md` covers a bad
deploy on Cloud Run, the loss of a region and a leaked secret.

## Not covered

- Nothing was deployed to a Google project: that needs an account (ADR 0067).
- Gateway topologies with Java services, which Java does not have yet.

## Testing

- `tests/cli/kubernetes.test.mjs` and `tests/cli/serverless.test.mjs` check the files of the fixtures `java-kube-store` and
  `java-run-store`: user, commands, memory, and that the service reads every setting of the chart.
- The CI job `generated-kubernetes` deploys `java-kube-store` to kind and runs the cluster-loss drill; `generated-serverless` starts
  `java-run-store` with exactly the settings that the deploy script fills in.
- The memory was measured with the conformance suites of `java-store`, in the base image of the service with the limits of a pod
  (read-only, no capabilities) and a heap that was full from the start.
