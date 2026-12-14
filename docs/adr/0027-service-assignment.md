# ADR 0027 — JDL applications, deployments and service assignment (Phase 5, part 1)

Status: proposed, 2026-12-14 (Phase 5). Builds on ADRs 0003 (IR) and 0014 (layout). Part of issue #39.

## Context
Phase 5 generates microservices: a gateway plus services, each with its own database, deployed with Compose or
Kubernetes. JHipster describes that topology in JDL with `application { config { ... } entities ... }`,
`deployment { ... }` and the `microservice A with store` option. Until now the compiler parsed those blocks and
refused them (`NK4001`), so nothing downstream could see which entity belongs to which service.

## Decision
1. **Parse, do not skip.** `application` blocks take a `config { key value }` block and options; `entities` lists
   (with `*` and `except`) say which entities an application serves. `deployment` blocks are a `config` body. Values
   are strings, numbers, booleans, dotted names (`com.shop.store`) or lists.
2. **IR v1, additive.** `applications[]` (`name` from `baseName`, `type` monolith | gateway | microservice, `port` from
   `serverPort`, `entities`, every config entry in `config`) and `deployments[]` (`type` docker-compose | kubernetes,
   `applications` from `appsFolders`, `config`) appear only when declared, so existing IR, snapshots and goldens
   are unchanged. Entities gain `service`, their owning application.
3. **Ownership rules.** A microservice owns what it lists; a gateway owns what no microservice lists (JHipster
   gateways list every entity to route them); `microservice ... with` must agree with the blocks. Each entity has
   exactly one owner once gateways or microservices are declared. A monolith block owns nothing and cannot be mixed
   with services.
4. **No hidden distribution.** A relationship between entities of different services is an error (`NK3019`): a
   foreign key cannot cross databases, and an implicit remote join would hide partial failures. Explicit federation
   (later in P5) is the supported way to link services.
5. **Project config stays in charge.** Auth, database, tenancy and security come from `stackfoundry.config.yaml`;
   JHipster settings (`packageName`, `buildTool`, `authenticationType`, …) are kept in `config` for reference and
   conversion only. Options inside an application block apply to that application's entities.
6. **Conversion.** JDL output writes the blocks back (round trip is IR-equal); GDL output reports them as `NK6001`.
7. **Capabilities.** `topology.gateway` and `topology.microservice` are planned until the generator lands (next
   part), so `generate` stops with a clear finding instead of producing a monolith. JDL `kubernetes` deployments
   need `deployment.kubernetes`; a monolith block needs nothing new.

## Consequences
- New diagnostics: `NK3017` unknown application, `NK3018` invalid application or deployment setting, `NK3019`
  relationship across services.
- The next parts render `services/<service>/` per microservice and a gateway from `applications[]`, and the
  Kubernetes/Helm output from `deployments[]`.
