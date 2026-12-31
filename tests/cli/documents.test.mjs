// Document entities (P5, ADR 0044): @Document entities are stored in MongoDB next to PostgreSQL, with a strict
// $jsonSchema validator per collection, the relational API conventions and their own backup, restore and drill.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../packages/core/cli/dist/index.js';

const cli = (cwd, ...args) => run(args, '0.0.0', { cwd });
const at = (dir, path) => join(dir, ...path.split('/'));
const read = (dir, path) => readFileSync(at(dir, path), 'utf8');
function project(edit) {
  const dir = mkdtempSync(join(tmpdir(), 'stackfoundry-documents-'));
  cpSync(new URL('../fixtures/generator/doc-store/', import.meta.url), dir, { recursive: true });
  if (edit) edit(dir);
  return dir;
}
const editFile = (dir, path, fn) => writeFileSync(at(dir, path), fn(read(dir, path)));

test('documents: collections, strict validators, the REST API, compose and recovery', () => {
  const dir = project();
  try {
    const out = cli(dir, 'generate');
    assert.equal(out.exitCode, 0, out.stderr);
    const collections = read(dir, 'apps/api/src/documents/collections.generated.ts');
    assert.match(collections, /name: 'patient', validator: \{"\$jsonSchema":\{"bsonType":"object","required":\["_id","tenantId","createdDate","lastModifiedDate","name","mrn","revision"\],"additionalProperties":false/);
    assert.match(collections, /"clinicalData":\{"bsonType":"object","additionalProperties":false,"properties":\{"vitals":\{"bsonType":"object","additionalProperties":false,"properties":\{"bpm":\{"bsonType":\["int","long","double"\],"multipleOf":1,"minimum":20,"maximum":250\}/);
    assert.match(collections, /"name":"unique_mrn","key":\{"tenantId":1,"mrn":1\},"unique":true/, 'unique values are unique per tenant');
    assert.match(collections, /name: 'visit'.*"ownerSubject":\{"bsonType":"string"/, 'rows: owner stores the creator');
    const store = read(dir, 'apps/api/src/documents/mongo-store.generated.ts');
    assert.match(store, /writeConcern: \{ w: 'majority', journal: true \}/);
    assert.match(store, /validationLevel: 'strict', validationAction: 'error'/);
    const dto = read(dir, 'apps/api/src/modules/core/documents/patient/dto/patient.dto.generated.ts');
    assert.match(dto, /export class PatientClinicalDataVitals \{/);
    assert.match(dto, /@v\.ValidateNested\(\)\n {2}@Type\(\(\) => PatientClinicalData\)/);
    assert.match(dto, /@v\.ValidateIf\(\(_o: unknown, value: unknown\) => value !== undefined\)\n {2}@v\.IsString\(\)/, 'PATCH cannot clear a required field');
    const service = read(dir, 'apps/api/src/modules/core/documents/visit/services/visit.service.generated.ts');
    assert.match(service, /const ownerSubject = currentRowOwner\(VISIT_POLICY, action\);/);
    assert.match(service, /if \(!tenantId\) throw new NotFoundException/, 'fail closed without a tenant');
    assert.match(service, /\$regex: escapeRegex\(String\(w\.value\)\)/, 'contains never becomes a regular expression from input');
    const versioned = read(dir, 'apps/api/src/modules/core/documents/patient/services/patient.service.generated.ts');
    assert.match(versioned, /if \(expected !== current\['revision'\]\) throw new ConflictException/, '@Version: a stale version is refused');
    assert.match(versioned, /findOneAndUpdate\(\{ _id: id, revision: expected,/, '@Version: check and change are one atomic step');
    assert.match(dto, /export class UpdatePatientDto \{[\s\S]*?@v\.IsInt\(\)\n {2}@v\.Min\(1\)\n {2}revision!: number;/, 'PATCH must send the version');
    assert.match(versioned, /return \{ tenantId, deletedAt: null, _deleting: \{ \$exists: false \} \};/, '@SoftDelete: every query leaves deleted documents out');
    assert.match(versioned, /updateOne\(\{ _id: id, \.\.\.this\.scope\('delete'\) \} as Filter<Stored>, \{ \$set: \{ deletedAt: new Date\(\)/, '@SoftDelete: DELETE keeps the document');
    assert.match(collections, /"name":"unique_mrn","key":\{"tenantId":1,"mrn":1\},"unique":true,"partialFilterExpression":\{"deletedAt":null,"isDraft":false\}/, '@SoftDelete and @Draftable: unique among live, published documents');
    assert.match(collections, /backfill: \{ isDraft: false, draftOfId: null \}/, '@Draftable: older documents get isDraft at start-up');
    assert.match(versioned, /\.\.\.\(drafts \? \{\} : \{ isDraft: false \}\)/, '@Draftable: lists leave drafts out unless asked');
    assert.match(versioned, /async publish\(id: string\)/, '@Draftable: publish');
    assert.match(versioned, /_events: \[this\.events\.pending\('created'\)\],/, 'messaging: a create carries its event in the document');
    assert.match(versioned, /\$set: \{ _deleting: true \}, \$push: \{ _events: this\.events\.pending\('deleted'\) \}/, 'messaging: a delete keeps a tombstone until its event is in the outbox');
    assert.match(read(dir, 'apps/api/src/documents/document-events.generated.ts'), /ON CONFLICT \(event_id\) DO NOTHING/, 'messaging: a flush made twice is one event');
    assert.match(read(dir, 'apps/api/src/documents/document-events.generated.ts'), /INSERT INTO search_queue/, '@Searchable: changes are queued for the index');
    assert.match(versioned, /async search\(text: string, page: number, size: number\)/, '@Searchable: search through the read path');
    assert.match(read(dir, 'apps/api/src/search/search-client.generated.ts'), /"Patient": \{ token: "patient", table: '', collection: "patient"|'Patient': \{ token: 'patient', table: '', collection: 'patient'/, '@Searchable: the document resource');
    assert.ok(existsSync(at(dir, 'disaster-recovery/search/reindex-documents.generated.mjs')), '@Searchable: reindex from MongoDB');
    const gql = read(dir, 'apps/api/src/graphql/graphql.schema.generated.ts');
    assert.match(gql, /type Patient \{\n  id: ID!\n  name: String/, 'graphql: documents get a type with their top-level fields');
    assert.match(gql, /patient: async \(\{ id \}: \{ id: string \}\) => \{ requireRead\('patient:read'\); return patientDocuments\.findOne\(await recordId\(id\)\); \}/, 'graphql: documents read through their service');
    assert.doesNotMatch(gql.slice(gql.indexOf('type Patient {'), gql.indexOf('type PatientPage')), /clinicalData/, 'graphql: nested objects stay on REST');
    assert.match(versioned, /private async dropDrafts\(id: string\)/, '@Draftable: drafts go with their original');
    assert.match(versioned, /await this\.clinicRefs\.findOne\(dto\.clinicId\)/, 'a reference is checked through the target service (its read rules apply)');
    assert.match(versioned, /throw new BadRequestException\('clinicId: no Clinic with that id'\)/);
    assert.match(read(dir, 'apps/api/src/documents/documents.module.generated.ts'), /imports: \[ClinicModule\]/);
    assert.match(read(dir, 'apps/api/src/modules/core/documents/visit/services/visit.service.generated.ts'), /private readonly patientRefs: PatientDocumentService/);
    const values = read(dir, 'deploy/helm/doc-store/values.yaml');
    assert.match(values, /documentPeers:\n\s+- podSelector:\n\s+matchLabels:\n\s+"stackfoundry\.io\/documents": api/, 'the API reaches only its MongoDB');
    assert.match(values, /api-secrets: DATABASE_URL, JWT_SECRET, MESSAGING_URL, SEARCH_URL, SEARCH_API_KEY, MONGO_URL/);
    const drill = read(dir, 'deploy/kind/cluster-loss-drill.generated.sh');
    assert.match(drill, /mongodump --quiet .* --db doc-store --archive --gzip' \| age -r "\$BACKUP_AGE_RECIPIENT"/, 'the drill backs MongoDB up encrypted');
    assert.match(drill, /lost the marker document/);
    assert.match(versioned, /withDefaults\(\{ \.\.\.dto \}, PATIENT_DEFAULTS\)/, 'create and PUT fill schema defaults');
    assert.match(dto, /export const PATIENT_DEFAULTS: Readonly<Record<string, unknown>> = \{ active: true \};/);
    assert.match(versioned, /return redact\(toJson\(rest\) as PatientResponseDto, hiddenFields\('patient', currentRoles\('patient:read'\)\)\);/, 'field policies: hidden fields never leave the service');
    assert.match(versioned, /dto = await this\.writable\(dto, 'create'\);/, 'field policies: values the caller may not set are dropped and audited');
    assert.match(read(dir, 'apps/api/src/security/policies/policies.generated.ts'), /'patient': \{\n {4}birthDate: \{ read: \['ROLE_ADMIN'\], write: \['ROLE_ADMIN'\] \},/);
    const controller = read(dir, 'apps/api/src/modules/core/documents/patient/controllers/patient.controller.generated.ts');
    assert.match(read(dir, 'apps/api/src/modules/core/documents/patient/controllers/patient.controller.generated.ts'), /@Post\(':id\/restore'\)\n {2}@RequirePermission\(PATIENT_PERMISSIONS\.delete\)/, 'restore needs the delete permission');
    assert.match(controller, /@Post\(\)\n {2}@RequirePermission\(PATIENT_PERMISSIONS\.create\)/);
    const policies = read(dir, 'apps/api/src/security/policies/policies.generated.ts');
    assert.match(policies, /'visit:create': \{ public: false, roles: \['ROLE_ADMIN', 'ROLE_USER'\] \}/);
    assert.match(policies, /'visit': \{ rows: 'owner'/);
    const config = read(dir, 'apps/api/src/config/configuration.generated.ts');
    assert.match(config, /MONGO_URL must use tls=true in production/);
    assert.match(config, /MONGO_URL may not turn off certificate checks/);
    const compose = read(dir, 'infrastructure/docker/compose.generated.yaml');
    const svc = compose.split(/^ {2}mongo:$/m)[1].split(/^ {2}\S/m)[0];
    assert.match(svc, /image: mongo:8\.2/);
    assert.match(svc, /read_only: true/);
    assert.match(svc, /cap_drop:\n {6}- ALL/);
    assert.doesNotMatch(svc, /ports:/, 'MongoDB is not published on the host');
    assert.match(compose, /MONGO_URL: mongodb:\/\/api:\$\{MONGO_APP_PASSWORD:\?set MONGO_APP_PASSWORD\}@mongo:27017\/doc-store\?authSource=doc-store/);
    assert.match(read(dir, 'infrastructure/docker/mongo-init.generated.js'), /roles: \[\{ role: 'readWrite', db: database \}, \{ role: 'schemaValidator', db: database \}\]/);
    assert.match(read(dir, 'infrastructure/docker/mongo-init.generated.js'), /privileges: \[\{ resource: \{ db: database, collection: '' \}, actions: \['collMod'\] \}\]/, 'collMod on its own database only (validators at start-up)');
    assert.match(read(dir, 'apps/api/src/health/health.controller.generated.ts'), /this\.documents\.ping\(\)/);
    for (const f of ['disaster-recovery/mongodb/backup-mongodb.generated.sh', 'disaster-recovery/mongodb/restore-mongodb.generated.sh', 'disaster-recovery/runbooks/mongodb-recovery.md',
      'tests/generated/documents/documents.test.ts', 'tests/generated/disaster-recovery/documents-restore.test.ts']) assert.ok(existsSync(at(dir, f)), f);
    assert.match(read(dir, 'disaster-recovery/mongodb/backup-mongodb.generated.sh'), /mongodump --uri="\$MONGO_BACKUP_URL" --db="\$database" --archive --gzip \| age -r/);
    assert.match(read(dir, 'disaster-recovery/mongodb/restore-mongodb.generated.sh'), /sha256sum -c --status/);
    // One tenant's documents: in the tenant export, and restored on their own from an archive.
    assert.match(read(dir, 'disaster-recovery/export/export-tenant.generated.sh'), /node "\$DR_DIR\/mongodb\/tenant-documents\.generated\.mjs" export "\$tenant" "\$work\/export\/documents"/);
    assert.match(read(dir, 'disaster-recovery/export/export-tenant.generated.sh'), /"documentCounts":\$documents/);
    const tool = read(dir, 'disaster-recovery/mongodb/tenant-documents.generated.mjs');
    assert.match(tool, /const COLLECTIONS = \["patient","visit"\];/);
    assert.match(tool, /arg2 === LIVE\) die/, 'never restores from the live database onto itself');
    assert.match(tool, /await live\.deleteMany\(\{ tenantId: arg1 \}\);/);
    assert.match(read(dir, 'disaster-recovery/mongodb/restore-tenant-documents.generated.sh'), /RESTORE_CONFIRM:-\}" = "\$tenant"/);
    assert.match(read(dir, '.github/workflows/ci.generated.yml'), /mongo:8\.2/);
    assert.match(read(dir, 'apps/api/package.json'), /"mongodb": "8\.0\.0"/);
    const again = cli(dir, 'generate');
    assert.equal(again.exitCode, 0, again.stderr);
    assert.match(again.stdout, /Nothing changed\./);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('documents: @Embed entities become a nested object or a list of them (ADR 0052)', () => {
  const dir = project();
  try {
    assert.equal(cli(dir, 'generate').exitCode, 0);
    const visit = read(dir, 'apps/api/src/modules/core/documents/visit/dto/visit.dto.generated.ts');
    assert.match(visit, /export class VisitPrescriptions \{/);
    assert.match(visit, /type: \(\) => \[VisitPrescriptions\], maxItems: 1000/);
    assert.match(visit, /@v\.ValidateNested\(\{ each: true \}\)\n {2}@Type\(\(\) => VisitPrescriptions\)\n {2}prescriptions\?: \(VisitPrescriptions\)\[\];/);
    assert.match(read(dir, 'apps/api/src/modules/core/documents/patient/dto/patient.dto.generated.ts'), /emergencyContact\?: PatientEmergencyContact;/);
    // No collection, module or API of their own.
    assert.equal(existsSync(at(dir, 'apps/api/src/modules/core/documents/prescription')), false);
    assert.equal(existsSync(at(dir, 'apps/api/src/modules/core/entities/prescription')), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('documents: gRPC reads go through the document service', () => {
  const dir = project();
  try {
    const out = cli(dir, 'generate');
    assert.equal(out.exitCode, 0, out.stderr);
    const proto = read(dir, 'packages/contracts/proto/api.generated.proto');
    assert.match(proto, /rpc GetPatient\(GetPatientRequest\) returns \(Patient\);/);
    assert.match(proto, /message Patient \{\n  string id = 1;\n  optional string name = \d+;/);
    assert.match(proto, /optional bool is_draft = \d+;/, 'draft fields are part of the message');
    assert.doesNotMatch(proto.slice(proto.indexOf('message Patient {'), proto.indexOf('message GetPatientRequest')), /clinical_data/, 'nested objects stay on REST');
    const server = read(dir, 'apps/api/src/grpc/grpc.server.generated.ts');
    assert.match(server, /GetPatient: this\.unary\('patient:read', 'tenant', async req => toPatientMessage\(await patientDocuments\.findOne\(uuid\(req\['id'\]\)\)\)\),/);
    assert.match(server, /hiddenFields\('patient', currentRoles\('patient:read'\)\)/, 'hidden fields cannot be sorted on');
    assert.match(read(dir, 'tests/generated/documents/documents.test.ts'), /describe\('document grpc'/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('documents: unsupported combinations are refused with a reason', () => {
  const cases = [
    [d => editFile(d, 'config/stackfoundry.config.yaml', s => s.replace('  document: mongodb\n', '')), /[Dd]ocument entities need `persistence\.document: mongodb`/],
    [d => editFile(d, 'config/stackfoundry.config.yaml', s => s.replace('mode: shared', 'mode: schema').replace('  messaging: nats\n', '')), /document entities support tenancy single and shared for now/],
    [d => editFile(d, 'jdl/store.jdl', s => s + '\nrelationship ManyToOne { Clinic{patient} to Patient }\n'), /a relational entity cannot refer to a document entity/],
    [d => editFile(d, 'gdl/clinic.gdl', s => s.replace('float temp', 'float temp default=36.6')), /Patient\.clinicalData\.vitals\.temp: default values are supported on top-level scalar and enum fields of document entities only/],
    [d => editFile(d, 'gdl/clinic.gdl', s => s + '\nrelationship OneToMany { Patient{notes} to Visit{author} }\n'), /document entities support ManyToOne references only/],
    [d => editFile(d, 'gdl/clinic.gdl', s => s + '\nrelationship ManyToOne { Patient{lastVisit} to Visit }\n'), /Patient and Visit refer to each other/],
    [d => editFile(d, 'gdl/clinic.gdl', s => s.replace('@Document\nentity Visit {', '@Document @TrackViews\nentity Visit {')), /Visit: @TrackViews is not supported on document entities yet/],
    [d => editFile(d, 'gdl/clinic.gdl', s => s.replace('text    note', 'text    note\n    boolean isDraft')), /Visit\.isDraft: the name is reserved/],
    [d => editFile(d, 'gdl/clinic.gdl', s => s.replace('text    note', 'text    note\n    string  ownerSubject')), /Visit\.ownerSubject: the name is reserved/],
    // Embedded entities (ADR 0052).
    [d => editFile(d, 'jdl/store.jdl', s => s + '\nrelationship OneToOne { Clinic{contact} to Contact }\n'), /only document entities \(@Document\) can embed Contact/],
    [d => editFile(d, 'gdl/clinic.gdl', s => s + '\nrelationship ManyToMany { Visit{contacts} to Contact }\n'), /embed with OneToOne or ManyToOne/],
    [d => editFile(d, 'gdl/clinic.gdl', s => s.replace('@Embed\nentity Contact', '@Embed @Audited\nentity Contact')), /Contact: an embedded entity has no records of its own, so it cannot have audited/],
    [d => editFile(d, 'gdl/clinic.gdl', s => s.replace('Patient{emergencyContact} to Contact', 'Patient{emergencyContact} to Prescription')), /Contact: embedded entity is not embedded anywhere/],
  ];
  for (const [edit, message] of cases) {
    const dir = project(edit);
    try {
      const out = cli(dir, 'generate');
      assert.notEqual(out.exitCode, 0, String(message));
      assert.match(out.stderr + out.stdout, message);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});
