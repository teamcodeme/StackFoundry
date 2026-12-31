# ADR 0100: The native Java backend, part 1

- Status: Accepted (Diya chose "NestJS, Go, Java, Python", 2026-12-27)
- Date: 2026-12-31
- Phase: P5
- Extends: [ADR 0060](0060-v1-backend-languages.md), [ADR 0063](0063-backend-conformance.md), [ADR 0078](0078-native-go-backend.md)

## Context

Java is the third backend language of v1.0. A Java service must do what the NestJS and Go services do: the same API contract,
tables, settings, security and recovery. ADR 0078 made one generator core with a `Backend` for each language, and showed that
a tested runtime with a description of each entity is less code to keep right than code for each entity.

## Decision

1. **`backend: { language: java, framework: spring-boot, provider: native }` generates a Java 21 service**, a Maven project
   in `apps/api`. The contract, SDK, Postman collection, suites, SQL, backups, runbooks and pipelines are the shared ones.
2. **A runtime plus descriptions, as for Go.** `packages/generators/java/runtime` is a normal Maven project with tests. It is
   copied into each project as the package `<name>.api.platform`, so the project depends on nothing of ours. For each entity
   there are three files: its class, its description, and your rules (`<Entity>Rules.java`, written once).
3. **Spring Boot starts the service, holds its components and brings Tomcat, but not Spring MVC or Spring Security.** One
   servlet receives every request, so there is one order of checks, and no controller or filter can be added that skips them.
   Your own routes are components too (`Routes`), and go through the same checks. Developers keep what they know: components,
   constructor injection and `@SpringBootTest`.
4. **Plain JDBC with HikariCP, no JPA.** The statements are few, fixed in form, and always have bound values. An entity class
   is a plain object, not a managed one, so nothing is loaded or saved behind your back.
5. **Few, known libraries besides:** Jackson, Nimbus JOSE for tokens, the Prometheus client, and RE2/J for patterns. RE2/J
   takes linear time and reads patterns as Go does, so both languages share one translation from JavaScript. Every
   version is fixed in `pom.xml`. The compiler treats warnings as errors, and SpotBugs runs with `npm run lint`.
6. **A Java file has the name of its class.** It cannot carry `.generated` in its name, so its first line says whether it is
   generated or yours. The layout planner and the ownership rules of regeneration know each path as before.
7. **The same operations.** A migration is one `.sql` file with `-- up` and `-- down`. `java -jar api.jar migrate`,
   `--status`, `--revert n` and `health` do what the Go program does, on the same tables.
8. **What Java cannot do yet is refused by name.** Part 1 has REST with every record tool and report, one tenant, sign-in
   with a shared secret, Keycloak or OIDC, access policies, metrics, logs, status, and recovery. The other features stop the
   generator with a message until they are built. So do names that Java cannot hold: an entity named like a class of
   `java.lang` that the generated code uses, or two entities that would share a package.

## Security (STRIDE)

| Threat | Risk | Control |
|---|---|---|
| Spoofing | A token with algorithm `none`, or signed with the public key as a shared secret | The algorithms are fixed by the settings; issuer, audience, expiry and subject are required |
| Spoofing | A caller writes its own `X-Forwarded-For` | Only the addresses added by the trusted number of proxies count |
| Tampering | SQL in a value or a name | Values are bound; names come only from the schema and are quoted; filters and sorting use an allow-list |
| Tampering | A body sets the owner, version or id | Unknown properties are refused, names are compared exactly |
| Tampering | Text of the schema ends a comment or string of the generated code | Comments and strings are escaped, also Java's `\u` escapes, which the compiler reads everywhere |
| Repudiation | A change without a trace | Changes and refused access go to `audit_log` |
| Information disclosure | Errors, logs or exports show too much | A 5xx has a title only; tokens and passwords are removed from logs; hidden fields are left out of exports and look unknown in filters |
| Information disclosure | A formula in an export runs in a spreadsheet | Such text gets a leading apostrophe in CSV, and is inline text in XLSX |
| Denial of service | Large bodies, slow callers, long statements, slow patterns | Limits on body, headers, page and list sizes; deadlines; statement timeout; a request limit for each client and route; a limit on exports at once; patterns in linear time |
| Elevation of privilege | A route without a check | A route needs a token unless it is marked open, and an extension cannot open a permission to everyone |
| Elevation of privilege | Objects made from input by class name | Java serialization and polymorphic JSON are not used; a body is read as a tree and checked field by field |

The image is distroless, has no shell and runs as user 65532. It works with a read-only file system and needs an empty,
writable `/tmp` for Tomcat, which the generated Compose file gives it.

## Disaster recovery

No new store. The scripts, runbooks and drills are the shared ones. The rollback test runs `migrate --revert` on the built
program, and every migration goes through a backup that was verified by a restore.

## Consequences

- NestJS and Go projects do not change.
- The service needs more memory than a Go service and starts more slowly (about 150 MB and 1.5 seconds for `java-store` on the
  machine of this change), because it runs on a Java virtual machine.
- A stopped service ends with exit code 143. That is how Java answers a request to stop, after it has finished its work.
- Building needs Java 21 and Maven, in CI those of the GitHub runner. Known vulnerabilities in the libraries are found by
  OSV-Scanner, which reads `pom.xml` and what its libraries bring with them.

## Testing

The CI job `generated-java` generates `java-store`, the schema of `demo-store`, and runs SpotBugs, the unit tests with a
database, OSV-Scanner, the conformance suites as a role that owns nothing, the container image, the recovery drills, and a
schema change with its migration. A test compares contract and suites with those of NestJS, file by file.
