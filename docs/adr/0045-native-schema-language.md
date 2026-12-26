# ADR 0045: One native StackFoundry schema language (proposed)

Status: **Proposed**, for Diya's review before any parser work.
Decision owner: Diya (chose "native language, keep JDL and GDL as imports", 2026-12-26).

## Context
StackFoundry reads JDL (JHipster) and GDL (go-duck). Both feed one compiler and become one IR (ADR 0011), so
everything after parsing is already unified. But a user still has to pick a dialect, and each dialect can express
only part of the IR:

- JDL has applications, deployments and microservice assignment, but no nested documents, field annotations or
  go-duck entity features.
- GDL has documents, nested objects, `@Version` and the go-duck features, but no applications or deployments.
- Several things exist only as StackFoundry extensions bolted onto one dialect, and others are config-only.

The goal is one language that can express the whole IR, so a project never mixes dialects. "SDL" is not used as
the name because GraphQL already owns it.

## Decision
1. **A third front end, not a rewrite.** A new parser produces the same AST and IR as the other two. Generators,
   regeneration, snapshots and migrations do not change.
2. **Native is the default.** `stackfoundry init` writes the native format, and the docs lead with it.
3. **JDL and GDL stay supported as imports.** They keep parsing as they do now. `stackfoundry convert --to native`
   moves files over and reports anything lossy, the same way `convert` does today.
4. **Superset of the IR.** Anything the IR can hold can be written natively, so `convert` from JDL or GDL to native
   is always lossless. The reverse can be lossy and says so.
5. **One syntax per idea.** No type-first/name-first ambiguity: fields are `name: Type modifiers`. Keywords are
   lower case. Annotations use `@` everywhere (entity, field, relationship).
6. **Strict.** Unknown annotations, options and modifiers are errors with a code and a fix, never ignored.

## Proposed syntax (sketch)
```
// clinic.sf: one file can hold everything; several files are merged as today.
application store {
  kind gateway
  entities *                       // or a list; microservices list theirs
}
application catalog { kind microservice  entities Product, Category }

enum Severity { LOW, MEDIUM, HIGH }

@audited @softDelete
entity Product {
  name:     String(120) required unique
  price:    Decimal min(0)
  tags:     List<String>
  @version  revision: Long
}

@document @audited @draftable
entity Patient {
  name:      String(120) required
  mrn:       String(40) required unique
  active:    Boolean default(true)
  clinicalData {                   // nested object (documents only)
    vitals { bpm: Integer min(20) max(250)  measuredAt: Instant }
    allergies: List<String>
    severity:  Severity
  }
}

relationship Patient.clinic -> Clinic          // ManyToOne
relationship Visit.patient  -> Patient required
relationship Order.lines   <->* OrderLine.order // OneToMany with inverse

paginate Product with pagination
service * with serviceClass
```

Open points for review:
- **Name and extension.** Options: "Blueprint" with `.blueprint` (matches "One blueprint. Every stack."), or
  `.sf` / `.sfl`. Recommendation: `.blueprint`, because it is unambiguous and searchable.
- **Relationship arrows** (`->`, `<->`, `->*`) or JDL-style `relationship ManyToOne { A{x} to B }` blocks.
  Recommendation: keep JDL-style blocks as the primary form, since most users already know them. Add arrows later
  only if people ask for them.
- **Whether config moves in.** Today security, tenancy and deployment are in `stackfoundry.config.yaml`.
  Recommendation: keep them there. The schema describes the domain, the config describes how it runs.

## Plan (each step a PR)
1. This record and a grammar spec in `docs/language/native.md`, with the compatibility matrix extended to three
   columns.
2. Parser and dialect detection (Chevrotain, reusing the shared lexer and AST), plus conformance tests: every
   existing fixture converted to native must produce the same IR.
3. `convert --to native`, `init` writing native, and the fixtures moved over (JDL and GDL fixtures kept for the
   import path).
4. Editor support: a TextMate grammar for syntax highlighting, then the Studio in P6.

## Consequences
- Three parsers to maintain. This is acceptable because they share the lexer, AST and validator, and the IR
  conformance tests keep them in step.
- Users of JHipster and go-duck can bring their files as they are and convert when ready.
- Nothing about generated apps changes.
