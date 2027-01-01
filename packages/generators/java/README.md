# Native Java generator

Generates a Java (Spring Boot) service: `backend: { language: java, framework: spring-boot, provider: native }`.
The design is [ADR 0100](../../../docs/adr/0100-native-java-backend.md).

- `src/`: the `Backend` of Java for the shared generator core (`packages/generators/nest/src/generate.ts`): commands, files,
  and `check.ts`, which refuses what the Java service cannot do yet, and names and patterns that it cannot hold.
- `runtime/`: a Maven project with the behaviour that all services share, and its tests. It is copied into each project:
  `stackfoundry.api` becomes the package of the project. Change it here, never in a generated project.
- The templates for entities, enums, policies and the start of the program are in `packages/core/templates/src/java/`.

Work on the runtime with Java 21 and Maven: `cd runtime && mvn -q test && mvn -q compile spotbugs:check`. Tests that need a
server are skipped without `TEST_DATABASE_URL` (PostgreSQL), `TEST_MESSAGING_URL` (`nats://` with JetStream, or `mqtt://`),
`TEST_CACHE_URL` (Redis or Valkey), `TEST_STORAGE_URL` (`http://key:secret@host:port` of an S3-compatible server) and
`TEST_SEARCH_URL` (`http://user:password@host:port`, Elasticsearch) and `TEST_MONGO_URL` (MongoDB). Building the templates package puts its files into the CLI
(`packages/core/templates/embed-runtime.mjs`).

Then generate a fixture and test it as a whole:

```sh
npm run build
cp -R tests/fixtures/generator/java-store /tmp/java-store
node packages/core/cli/bin/stackfoundry.mjs generate --config /tmp/java-store/config/stackfoundry.config.yaml
```
