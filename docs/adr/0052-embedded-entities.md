# ADR 0052: Embedded entities (@Embed)

- Status: Accepted
- Date: 2026-12-26
- Phase: P5 (go-duck and JHipster parity gap: @Embed / @embedded)

## Context

GDL `@Embed` and JDL `@embedded` mark an entity that has no records of its own: it only exists inside another
record, like the lines of an order or the address of a customer. The compiler already read the annotation, but
the generator refused it ("planned for P5"). Document entities (ADR 0044) can already hold nested objects, so an
embedded entity is a reusable, named shape for one of those.

## Decision

An embedded entity is used through a relationship from a document entity:

```
@Embed entity Prescription { string(120) drug required  int doses min(1) }
relationship OneToMany { Visit{prescriptions} to Prescription }   // a list of entries
relationship OneToOne  { Patient{emergencyContact} to Contact }    // one nested object (ManyToOne works too)
```

- **One nested object** for OneToOne and ManyToOne, **a list of objects** (at most 1000) for OneToMany. The field
  takes the relationship's name and `required` flag. The embedded entity's fields keep their types, constraints
  and nested objects, inside the usual nesting limit.
- **No collection, table, module or API** for the embedded entity. Its data is part of the document, so it is
  validated by the document's DTO (unknown properties refused, `ValidateNested`) and by the collection's
  `$jsonSchema`, read and written with the document, and covered by its permissions, tenant scope, events,
  search and backups.
- **Lists of objects on documents.** The document mapper now accepts a list whose element is a nested object, so
  the DTO gets one class for the entries and instants inside them are stored as BSON dates.
- **Refused with a reason:** embedding in a relational entity, ManyToMany, relationships from an embedded
  entity, entity features (`@Audited`, `@SoftDelete` and so on) or `@tenancy` on it, a `security.policies` entry
  for it, a field name that clashes, and an embedded entity that nothing embeds.

The inverse side that GDL names by default is ignored: an embedded entity cannot point back at its holder.

## Consequences

- JHipster-style `@embedded` schemas for MongoDB and go-duck `@Embed` schemas generate without changes.
- GraphQL and gRPC document reads keep leaving out object and list fields, as before.
- Not covered: embedding in relational entities (it would be a `jsonb` column), filtering or sorting on embedded
  fields, and partial updates of one list entry (PATCH replaces the whole field, like other nested objects).

## Security (STRIDE)

| Threat | Control |
| --- | --- |
| Tampering | Strict DTO validation per entry and the collection's `$jsonSchema`; unknown properties refused |
| Information disclosure | No API of its own; the holder's read permission, tenant scope and field policies apply |
| Denial of service | Lists capped at 1000 entries; the request body limit and nesting depth limit still apply |
| Elevation of privilege | No new routes or roles |

## Disaster recovery

No new store: embedded data lives in the holder's documents, so the MongoDB backup, restore, tenant export and
drill already cover it.
