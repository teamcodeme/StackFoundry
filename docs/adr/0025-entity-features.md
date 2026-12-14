# ADR 0025 — go-duck entity features on NestJS (Phase 4, part 8)

Status: proposed, 2026-12-14 (Phase 4). Builds on ADRs 0015, 0017 and 0021. Closes issue #33.

## Context
GDL (and JDL, as a StackFoundry extension) accepts go-duck's behavioural annotations: `@Audited`, `@SoftDelete`,
`@Draftable`, `@TrackViews`, `@ArchiveStatus` and `@ActiveStatus` (plus `softDelete *`, `draftable A, B`,
`trackViews *` and `archived *` directives). The compiler kept them in the IR, but the NestJS generator refused them
as planned for P4. The P4 exit criterion is that every go-duck entity annotation in the compatibility matrix has
generated, tested behaviour on NestJS. Optimistic locking (`@Version`) already has it since P2.

The behaviour follows go-duck 2.23 (templates `entity.go.hbs`, `controller.go.hbs`, `router.go.hbs`); where go-duck
leaves a gap (uniqueness of soft-deleted rows and drafts, field policies on publish, who may see read receipts)
StackFoundry chooses the stricter option.

## Decision
1. **@Audited.** Columns `created_by`, `created_date`, `last_modified_by`, `last_modified_date` (dates `NOT NULL
   DEFAULT now()`). The service stamps them from the caller's subject on create, replace, update, restore and
   publish; request bodies cannot set them (the DTO whitelist refuses them). Responses include them; lists filter on
   `createdBy`/`lastModifiedBy` and the dates and sort on the dates. `GET /{id}/history` (read permission, row
   policies apply) returns the record's `data.*` entries from the append-only audit log, newest first, at most 100,
   in the caller's tenant only.
2. **@SoftDelete.** `deleted_at` (TypeORM `DeleteDateColumn`, indexed). `DELETE` sets it; TypeORM leaves such rows out
   of every find, count and join, so reads, lists, updates and reference checks treat them as gone. `POST
   /{id}/restore` (delete permission) brings one back; it is audited as `data.restore`.
3. **@Draftable.** `is_draft` and `draft_of_id` (foreign key to the same table, `ON DELETE CASCADE`, a check that only
   drafts point at another row). `POST /{id}/draft` (update permission) copies the record's fields and references
   into a new draft owned by the caller; lists leave drafts out unless the query filters on `isDraft` or
   `draftOfId`; drafts are changed through the normal `PATCH`/`PUT`. `POST /{draft}/publish` copies the draft onto
   its original (version bumped) and removes the draft in one transaction. Fields the caller may not write under a
   field policy keep the original's value, so publishing cannot get around a write policy. Drafts count against
   tenant quotas.
4. **Uniqueness.** With `@SoftDelete` or `@Draftable`, unique fields and one-to-one references are partial unique
   indexes over live, published rows (`WHERE "deleted_at" IS NULL AND NOT "is_draft"`) instead of `UNIQUE`
   constraints: a draft can hold its original's values and a deleted value can be used again. A restore that would
   duplicate a value answers 409. Regeneration turns an existing constraint into the index (reviewed migration step).
5. **@TrackViews (read receipts).** Table `<table>_read_receipt (record_id, receiver_subject, is_seen, seen_at,
   created_at)`, removed with its record; tenant column, composite foreign key and row-level security in shared
   tenancy, placed with its record in schema and database tenancy, included in backups, tenant restore and tenant
   export. `POST /{id}/assign-receivers` (update permission, body `{ "receivers": [...] }`, 1–1000 subjects) adds
   receivers and keeps the status of those already tracked; `GET /{id}/view` (read permission) returns the record and
   marks it seen for the caller in the same transaction (the first view keeps its time); `GET /{id}/receipts`
   (update permission) lists receivers. go-duck marks views in a goroutine and returns statuses to any reader;
   StackFoundry marks synchronously and keeps statuses for callers who may update the record.
6. **@ArchiveStatus / @ActiveStatus.** A required boolean field `archived` (default false) or `isActive` (default
   true, always true on create as in go-duck), unless the schema declares that boolean field itself. They are normal
   fields: request DTOs, filters, sorting and the frontends' forms include them.
7. Every feature endpoint reuses the permission of the CRUD action it amounts to, so the policy matrix, simulation
   and adversarial policy tests cover them without new permissions. The OpenAPI contract, the TypeScript contracts
   and the typed SDK gain the new properties and endpoints. Names the features use (`createdBy`, `deletedAt`,
   `isDraft`, `<Entity>ReadReceipt`, the receipt table) are checked for collisions at generation time.
8. Generated `tests/generated/contract/<entity>.features.test.ts` for every entity with a feature; CI runs it in the
   demo-store (single), tenant-store (shared) and db-store (database per tenant) fixtures through their new
   `Article`/`ArticleTag` schema.

## Consequences
- Capabilities `feature.audited`, `feature.softDelete`, `feature.draftable`, `feature.trackViews`,
  `feature.archiveStatus` and `feature.activeStatus` are supported by `native-nestjs`.
- Soft-deleted rows stay in the database (and in backups and exports) until removed by hand; there is no purge job.
- References from other entities to a soft-deleted row stay in place (the row still exists); new references to it are
  refused.
- `AuditService.change` accepts `restore`, `draft`, `publish` and `receivers`, and the service gains `history()`;
  every project's audit service file changes accordingly.
