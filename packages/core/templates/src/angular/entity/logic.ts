/**
 * Non-visual entity files (CRUDForge feature structure): models, API service, validators, mappers, form service,
 * constants, routing, custom extensions and the unit spec. One folder per entity under
 * src/app/features/<domain>/entities/<entity>/.
 */
import type { EntityModel, FieldModel, ProjectModel, RelationModel } from '../../nest/model.js';
import { GENERATED_TS, SCAFFOLD_TS, file, lines, q } from '../../nest/shared/code.js';
import { APP_FROM_SUB, SIBLING_FROM_SUB, contractsModule, controlOf, editable, entityLabel, exampleValue, humanize, isMany, listFields, pluralLabel, references } from '../view.js';

const C = (e: EntityModel) => e.name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toUpperCase();
export const constName = C;

const enumsOf = (e: EntityModel) => [...new Set(e.fields.filter(f => f.enumName).map(f => f.enumName!))].sort();
const canCreate = (e: EntityModel) => e.actions.includes('create');
const canUpdate = (e: EntityModel) => e.actions.includes('update');

/** Form value type of a field. */
function formType(f: FieldModel): string {
  switch (controlOf(f)) {
    case 'checkbox': return 'boolean | null';
    case 'integer': case 'number': return 'number | null';
    case 'enum': return `${f.enumName} | null`;
    case 'enum-list': return `${f.enumName}[]`;
    default: return 'string | null';
  }
}

/** Entity response -> form value expression. */
function toForm(f: FieldModel): string {
  const v = `e.${f.name}`;
  // A field under a read policy is missing from the response for callers who may not see it.
  const hideable = f.access?.read !== undefined;
  switch (controlOf(f)) {
    case 'datetime': return `toLocalInput(${v})`;
    case 'json': return `${v} === null || ${v} === undefined ? null : JSON.stringify(${v}, null, 2)`;
    case 'list': return hideable ? `${v} === null || ${v} === undefined ? null : ${v}.join('\\n')` : `${v} === null ? null : ${v}.join('\\n')`;
    case 'enum-list': return `[...(${v} ?? [])]`;
    case 'checkbox': return hideable ? `${v} ?? false` : v;
    default: return hideable ? `${v} ?? null` : v;
  }
}

/** Form value -> wire expression (nullable). */
function fromForm(f: FieldModel): string {
  const v = `v.${f.name}`;
  const el = f.kind === 'list' ? f.tsType.replace(/\[\]$/, '') : '';
  switch (controlOf(f)) {
    case 'datetime': return `fromLocalInput(${v})`;
    case 'json': return `parseJson(${v})`;
    case 'list': return el === 'number' ? `splitLines(${v})?.map(Number) ?? null` : el === 'boolean' ? `splitLines(${v})?.map(x => x === 'true') ?? null` : `splitLines(${v})`;
    case 'enum-list': return v;
    case 'integer': case 'number': case 'checkbox': case 'enum': return v;
    default: return `emptyToNull(${v})`;
  }
}

/** Wire property assignments for create/update bodies. */
function bodyLines(e: EntityModel): string[] {
  const out: string[] = [];
  for (const f of editable(e)) {
    const expr = fromForm(f);
    out.push(`    ${f.name}: ${f.required ? `need(${expr}, ${q(f.name)})` : expr},`);
    if (f.kind === 'imageBlob') out.push(`    ${f.name}ContentType: emptyToNull(v.${f.name}ContentType),`);
  }
  for (const r of references(e)) {
    out.push(isMany(r) ? `    ${r.dtoProperty}: [...v.${r.dtoProperty}],` : `    ${r.dtoProperty}: ${r.required ? `need(v.${r.dtoProperty}, ${q(r.dtoProperty!)})` : `v.${r.dtoProperty}`},`);
  }
  return out;
}

/** models/<entity>.model.generated.ts */
export function modelFile(e: EntityModel, m: ProjectModel): string {
  const types = [e.name, ...(canCreate(e) ? [`Create${e.name}`] : []), ...(canUpdate(e) ? [`Update${e.name}`] : [])].filter(Boolean);
  const enums = enumsOf(e);
  return file(lines(
    GENERATED_TS,
    `// ${e.name}: the API contract types (from packages/contracts) and what the form edits.`,
    `import type { ${[...types, 'Page', ...enums].join(', ')} } from '${contractsModule(m)}';`,
    '',
    `export type { ${[...types, ...enums].join(', ')} };`,
    `export type ${e.name}Page = Page<${e.name}>;`,
    '',
    '/** Values as the form holds them: dates and JSON as text, references as ids. */',
    `export interface ${e.name}FormValue {`,
    ...editable(e).flatMap(f => [`  ${f.name}: ${formType(f)};`, ...(f.kind === 'imageBlob' ? [`  ${f.name}ContentType: string | null;`] : [])]),
    ...references(e).map(r => `  ${r.dtoProperty}: ${isMany(r) ? 'string[]' : 'string | null'};`),
    '}',
  ));
}

/** constants/<entity>.constants.generated.ts */
export function constantsFile(e: EntityModel, m: ProjectModel): string {
  const c = C(e);
  return file(lines(
    GENERATED_TS,
    `export const ${c}_LABEL = ${q(entityLabel(e))};`,
    `export const ${c}_PLURAL_LABEL = ${q(pluralLabel(e))};`,
    `export const ${c}_ROUTE = ${q('/' + e.resource)};`,
    '',
    '/** Permissions as the API names them (security/policies). The UI only hides what the API would refuse. */',
    `export const ${c}_PERMISSIONS = {`,
    ...(['read', 'create', 'update', 'delete'] as const).map(a => `  ${a}: ${q(`${e.kebab}:${a}`)},`),
    '} as const;',
    '',
    `export const ${c}_ACTIONS: readonly string[] = [${e.actions.map(q).join(', ')}];`,
    '',
    `export const ${c}_FIELD_LABELS = {`,
    ...editable(e).map(f => `  ${f.name}: ${q(humanize(f.name))},`),
    ...references(e).map(r => `  ${r.dtoProperty}: ${q(humanize(r.name))},`),
    '} as const;',
    '',
    `export const ${c}_LIST_COLUMNS = [${listFields(e).map(f => q(f.name)).join(', ')}] as const;`,
    `export const ${c}_SORTABLE: ReadonlySet<string> = new Set([${listFields(e).filter(f => f.sortable).map(f => q(f.name)).join(', ')}]);`,
    `export const ${c}_DEFAULT_PAGE_SIZE = ${Math.min(20, m.security.maxPageSize)};`,
  ));
}

/** services/<entity>.api.generated.ts */
export function apiService(e: EntityModel, m: ProjectModel): string {
  const c = C(e);
  return file(lines(
    GENERATED_TS,
    `// HTTP client for /api/${e.resource}. Paths and types come from the shared contracts.`,
    "import { HttpClient } from '@angular/common/http';",
    "import { Injectable, inject } from '@angular/core';",
    "import type { Observable } from 'rxjs';",
    `import { ${e.name.toUpperCase() === c ? `${c}_PATH` : `${e.name.toUpperCase()}_PATH as ${c}_PATH`} } from '${contractsModule(m)}';`,
    `import { type ListState, toHttpParams } from '${APP_FROM_SUB}shared/base/list-query.generated';`,
    `import type { ${[e.name, `${e.name}Page`, ...(canCreate(e) ? [`Create${e.name}`] : []), ...(canUpdate(e) ? [`Update${e.name}`] : [])].join(', ')} } from '../models/${e.kebab}.model.generated';`,
    '',
    "@Injectable({ providedIn: 'root' })",
    `export class ${e.name}Api {`,
    '  private readonly http = inject(HttpClient);',
    '',
    `  list(state: ListState): Observable<${e.name}Page> {`,
    `    return this.http.get<${e.name}Page>(${c}_PATH, { params: toHttpParams(state) });`,
    '  }',
    '',
    `  get(id: string): Observable<${e.name}> {`,
    `    return this.http.get<${e.name}>(\`\${${c}_PATH}/\${encodeURIComponent(id)}\`);`,
    '  }',
    canCreate(e) ? lines('', `  create(body: Create${e.name}): Observable<${e.name}> {`, `    return this.http.post<${e.name}>(${c}_PATH, body);`, '  }') : undefined,
    canUpdate(e) ? lines('', `  update(id: string, body: Update${e.name}): Observable<${e.name}> {`, `    return this.http.patch<${e.name}>(\`\${${c}_PATH}/\${encodeURIComponent(id)}\`, body);`, '  }') : undefined,
    e.actions.includes('delete') ? lines('', '  remove(id: string): Observable<void> {', `    return this.http.delete<void>(\`\${${c}_PATH}/\${encodeURIComponent(id)}\`);`, '  }') : undefined,
    '}',
  ));
}

/** validators/<entity>.schema.generated.ts — the same constraints the API enforces, for early feedback. */
export function validatorsFile(e: EntityModel): string {
  const c = C(e);
  const rules = (f: FieldModel): string[] => {
    const out: string[] = [];
    const create = f.required;
    if (create && controlOf(f) !== 'checkbox' && controlOf(f) !== 'enum-list') out.push('Validators.required');
    switch (f.kind) {
      case 'string': case 'text':
        if (f.minLength !== undefined) out.push(`Validators.minLength(${f.minLength})`);
        out.push(`Validators.maxLength(${f.maxLength ?? (f.kind === 'text' ? 1_000_000 : 255)})`);
        if (f.pattern !== undefined) out.push(`Validators.pattern(new RegExp(${q(f.pattern)}))`);
        break;
      case 'integer': case 'long':
        out.push('integer', `Validators.min(${f.min ?? (f.kind === 'integer' ? '-2147483648' : 'Number.MIN_SAFE_INTEGER')})`, `Validators.max(${f.max ?? (f.kind === 'integer' ? '2147483647' : 'Number.MAX_SAFE_INTEGER')})`);
        break;
      case 'float': case 'double':
        out.push('finite');
        if (f.min !== undefined) out.push(`Validators.min(${f.min})`);
        if (f.max !== undefined) out.push(`Validators.max(${f.max})`);
        break;
      case 'decimal':
        out.push('Validators.pattern(/^-?\\d{1,30}(\\.\\d{1,30})?$/)');
        if (f.min !== undefined) out.push(`decimalMin(${q(f.min)})`);
        if (f.max !== undefined) out.push(`decimalMax(${q(f.max)})`);
        break;
      case 'date': out.push('Validators.pattern(/^\\d{4}-\\d{2}-\\d{2}$/)'); break;
      case 'time': out.push('Validators.pattern(/^([01]\\d|2[0-3]):[0-5]\\d(:[0-5]\\d(\\.\\d{1,6})?)?$/)'); break;
      case 'duration': out.push('Validators.pattern(/^P(?!$)(\\d+Y)?(\\d+M)?(\\d+W)?(\\d+D)?(T(?=\\d)(\\d+H)?(\\d+M)?(\\d+(\\.\\d+)?S)?)?$/)', 'Validators.maxLength(64)'); break;
      case 'uuid': out.push('Validators.pattern(/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/)'); break;
      case 'json': out.push(`json(${f.maxBytes ?? 65_536})`); break;
      case 'blob': case 'imageBlob': out.push(`maxBase64Bytes(${f.maxBytes ?? 1_048_576})`); break;
      case 'list': out.push(controlOf(f) === 'enum-list' ? 'maxItems(1000)' : 'maxLines(1000)'); break;
    }
    return out;
  };
  const used = new Set(editable(e).flatMap(rules).map(r => r.replace(/\(.*$/, '')));
  const helper = (name: string, code: string) => (used.has(name) ? code : undefined);
  return file(lines(
    GENERATED_TS,
    `// Client-side checks for ${e.name}. The API validates again; these only give feedback before a round trip.`,
    `import { type ValidatorFn, Validators } from '@angular/forms';`,
    `import type { ${e.name}FormValue } from '../models/${e.kebab}.model.generated';`,
    '',
    helper('integer', "const integer: ValidatorFn = c => (c.value === null || c.value === '' || Number.isInteger(c.value) ? null : { integer: true });"),
    helper('finite', "const finite: ValidatorFn = c => (c.value === null || c.value === '' || Number.isFinite(c.value) ? null : { number: true });"),
    helper('decimalMin', 'const decimalMin = (min: string): ValidatorFn => c => (c.value === null || c.value === \'\' || Number(c.value) >= Number(min) ? null : { min: { min } });'),
    helper('decimalMax', 'const decimalMax = (max: string): ValidatorFn => c => (c.value === null || c.value === \'\' || Number(c.value) <= Number(max) ? null : { max: { max } });'),
    helper('json', lines(
      'const json = (maxBytes: number): ValidatorFn => c => {',
      "  if (c.value === null || c.value === '') return null;",
      '  if (new TextEncoder().encode(String(c.value)).length > maxBytes) return { maxBytes: { maxBytes } };',
      '  try { JSON.parse(String(c.value)); return null; } catch { return { json: true }; }',
      '};',
    )),
    helper('maxBase64Bytes', "const maxBase64Bytes = (maxBytes: number): ValidatorFn => c => (c.value === null || c.value === '' || Math.floor((String(c.value).length * 3) / 4) <= maxBytes + 2 ? null : { maxBytes: { maxBytes } });"),
    helper('maxItems', 'const maxItems = (max: number): ValidatorFn => c => (!Array.isArray(c.value) || c.value.length <= max ? null : { maxItems: { max } });'),
    helper('maxLines', "const maxLines = (max: number): ValidatorFn => c => (c.value === null || String(c.value).split('\\n').length <= max ? null : { maxItems: { max } });"),
    '',
    `export const ${c}_VALIDATORS: { readonly [K in keyof ${e.name}FormValue]: readonly ValidatorFn[] } = {`,
    ...editable(e).flatMap(f => [`  ${f.name}: [${rules(f).join(', ')}],`, ...(f.kind === 'imageBlob' ? [`  ${f.name}ContentType: [Validators.pattern(/^image\\/(png|jpeg|gif|webp)$/)],`] : [])]),
    ...references(e).map(r => `  ${r.dtoProperty}: [${r.required && !isMany(r) ? 'Validators.required' : ''}],`),
    '};',
  ));
}

/** mappers/<entity>.mapper.generated.ts */
export function mapperFile(e: EntityModel): string {
  const hasDatetime = editable(e).some(f => controlOf(f) === 'datetime');
  const hasJson = editable(e).some(f => controlOf(f) === 'json');
  const hasList = editable(e).some(f => controlOf(f) === 'list');
  const types = [e.name, `${e.name}FormValue`, ...(canCreate(e) ? [`Create${e.name}`] : []), ...(canUpdate(e) ? [`Update${e.name}`] : [])];
  const needed = editable(e).some(f => f.required) || references(e).some(r => r.required && !isMany(r));
  const anyText = editable(e).some(f => !['integer', 'number', 'checkbox', 'enum', 'enum-list', 'datetime', 'json', 'list'].includes(controlOf(f)) || f.kind === 'imageBlob');
  return file(lines(
    GENERATED_TS,
    `// ${e.name}: API values <-> form values. Instants are edited in local time and sent as UTC ISO-8601.`,
    `import type { ${types.join(', ')} } from '../models/${e.kebab}.model.generated';`,
    '',
    needed ? lines(
      '/** A required value the form validators guarantee; a missing one is a programming error, not user input. */',
      'function need<T>(value: T | null | undefined, field: string): T {',
      "  if (value === null || value === undefined) throw new Error('Missing required value: ' + field);",
      '  return value;',
      '}',
      '',
    ) : undefined,
    anyText ? "const emptyToNull = (value: string | null): string | null => (value === null || value.trim() === '' ? null : value);\n" : undefined,
    hasDatetime ? lines(
      "/** ISO instant -> value for <input type=\"datetime-local\"> in the browser's time zone. */",
      'export function toLocalInput(iso: string | null | undefined): string | null {',
      '  if (!iso) return null;',
      '  const d = new Date(iso);',
      '  if (Number.isNaN(d.getTime())) return null;',
      "  const pad = (n: number) => String(n).padStart(2, '0');",
      "  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;",
      '}',
      '',
      'export function fromLocalInput(local: string | null): string | null {',
      "  if (!local || local.trim() === '') return null;",
      '  const d = new Date(local);',
      '  return Number.isNaN(d.getTime()) ? null : d.toISOString();',
      '}',
      '',
    ) : undefined,
    hasJson ? "const parseJson = (text: string | null): unknown => (text === null || text.trim() === '' ? null : JSON.parse(text));\n" : undefined,
    hasList ? "const splitLines = (text: string | null): string[] | null => (text === null || text.trim() === '' ? null : text.split('\\n').map(x => x.trim()).filter(x => x !== ''));\n" : undefined,
    `export function empty${e.name}FormValue(): ${e.name}FormValue {`,
    '  return {',
    ...editable(e).flatMap(f => [`    ${f.name}: ${defaultFor(f)},`, ...(f.kind === 'imageBlob' ? [`    ${f.name}ContentType: null,`] : [])]),
    ...references(e).map(r => `    ${r.dtoProperty}: ${isMany(r) ? '[]' : 'null'},`),
    '  };',
    '}',
    '',
    `export function to${e.name}FormValue(e: ${e.name}): ${e.name}FormValue {`,
    '  return {',
    ...editable(e).flatMap(f => [`    ${f.name}: ${toForm(f)},`, ...(f.kind === 'imageBlob' ? [`    ${f.name}ContentType: e.${f.name}ContentType${f.access?.read ? " ?? null" : ""},`] : [])]),
    ...references(e).map((r: RelationModel) => (isMany(r) ? `    ${r.dtoProperty}: e.${r.name}.map(x => x.id),` : `    ${r.dtoProperty}: e.${r.name}?.id ?? null,`)),
    '  };',
    '}',
    canCreate(e) ? lines('', `export function toCreate${e.name}(v: ${e.name}FormValue): Create${e.name} {`, '  return {', ...bodyLines(e), '  };', '}') : undefined,
    canUpdate(e) ? lines('', `export function toUpdate${e.name}(v: ${e.name}FormValue${e.versionField ? ', version: number' : ''}): Update${e.name} {`, '  return {', ...bodyLines(e), e.versionField ? `    ${e.versionField}: version,` : undefined, '  };', '}') : undefined,
  ));
}

function defaultFor(f: FieldModel): string {
  const control = controlOf(f);
  if (control === 'enum-list') return '[]';
  if (f.tsDefault === undefined) return control === 'checkbox' && f.required ? 'false' : 'null';
  if (control === 'datetime' || control === 'json' || control === 'list') return 'null';
  return f.tsDefault;
}

/** services/<entity>-form.service.generated.ts */
export function formService(e: EntityModel): string {
  const c = C(e);
  return file(lines(
    GENERATED_TS,
    "import { Injectable, inject } from '@angular/core';",
    "import { FormBuilder, type FormControl, type FormGroup } from '@angular/forms';",
    `import type { ${e.name}FormValue } from '../models/${e.kebab}.model.generated';`,
    `import { empty${e.name}FormValue } from '../mappers/${e.kebab}.mapper.generated';`,
    `import { ${c}_VALIDATORS } from '../validators/${e.kebab}.schema.generated';`,
    '',
    `export type ${e.name}Form = FormGroup<{ [K in keyof ${e.name}FormValue]: FormControl<${e.name}FormValue[K]> }>;`,
    '',
    "@Injectable({ providedIn: 'root' })",
    `export class ${e.name}FormService {`,
    '  private readonly fb = inject(FormBuilder);',
    '',
    `  create(value: ${e.name}FormValue = empty${e.name}FormValue()): ${e.name}Form {`,
    `    const v = ${c}_VALIDATORS;`,
    '    return this.fb.nonNullable.group({',
    ...editable(e).flatMap(f => [`      ${f.name}: this.fb.nonNullable.control(value.${f.name}, [...v.${f.name}]),`, ...(f.kind === 'imageBlob' ? [`      ${f.name}ContentType: this.fb.nonNullable.control(value.${f.name}ContentType, [...v.${f.name}ContentType]),`] : [])]),
    ...references(e).map(r => `      ${r.dtoProperty}: this.fb.nonNullable.control(value.${r.dtoProperty}, [...v.${r.dtoProperty}]),`),
    '    });',
    '  }',
    '}',
  ));
}

/** routing/<entity>.routes.generated.ts */
export function routesFile(e: EntityModel): string {
  const c = C(e);
  const k = e.kebab;
  const editable = canCreate(e) || canUpdate(e);
  return file(lines(
    GENERATED_TS,
    "import type { Routes } from '@angular/router';",
    `import { ${e.name}ListComponent } from '../components/presentation/list/${k}-list.component.generated';`,
    `import { ${e.name}DetailComponent } from '../components/presentation/detail/${k}-detail.component.generated';`,
    editable ? `import { ${e.name}FormPageComponent } from '../components/forms/form-page/${k}-form-page.component.generated';` : undefined,
    `import { ${c}_LABEL, ${c}_PLURAL_LABEL } from '../constants/${k}.constants.generated';`,
    '',
    `export const ${e.camel}Routes: Routes = [`,
    `  { path: '', component: ${e.name}ListComponent, title: ${c}_PLURAL_LABEL },`,
    canCreate(e) ? `  { path: 'new', component: ${e.name}FormPageComponent, title: 'New ' + ${c}_LABEL.toLowerCase() },` : undefined,
    `  { path: ':id', component: ${e.name}DetailComponent, title: ${c}_LABEL },`,
    canUpdate(e) ? `  { path: ':id/edit', component: ${e.name}FormPageComponent, title: 'Edit ' + ${c}_LABEL.toLowerCase() },` : undefined,
    '];',
  ));
}

/** custom/<entity>-extensions.ts — yours, scaffolded once. */
export function extensionsFile(e: EntityModel): string {
  const types = [...(canCreate(e) ? [`Create${e.name}`] : []), ...(canUpdate(e) ? [`Update${e.name}`] : [])];
  return file(lines(
    SCAFFOLD_TS,
    `// Hooks for ${e.name} screens. Generated components call them; regeneration never touches this file.`,
    types.length ? `import type { ${types.join(', ')} } from '../models/${e.kebab}.model.generated';` : undefined,
    '',
    `export interface ${e.name}Extensions {`,
    canCreate(e) ? `  /** Adjust a create body before it is sent. */\n  beforeCreate?(body: Create${e.name}): Create${e.name};` : undefined,
    canUpdate(e) ? `  /** Adjust an update body before it is sent. */\n  beforeUpdate?(body: Update${e.name}): Update${e.name};` : undefined,
    '}',
    '',
    `export const ${e.camel}Extensions: ${e.name}Extensions = {};`,
  ));
}

/** testing/<entity>.generated.spec.ts — mapper round trip and validators, without a browser or a server. */
export function specFile(e: EntityModel): string {
  const c = C(e);
  const sample = editable(e).filter(f => f.example !== undefined && controlOf(f) !== 'json' && f.kind !== 'list');
  const required = editable(e).find(f => f.required && !['checkbox', 'enum-list'].includes(controlOf(f)));
  const long = editable(e).find(f => f.kind === 'string');
  const values = sample.map(f => {
    const value = exampleValue(f.example);
    return value === undefined ? undefined : `    ${f.name}: ${JSON.stringify(value)},`;
  }).filter((x): x is string => x !== undefined);
  return file(lines(
    GENERATED_TS,
    "import { TestBed } from '@angular/core/testing';",
    `import { empty${e.name}FormValue${canCreate(e) ? `, toCreate${e.name}` : ''} } from '../mappers/${e.kebab}.mapper.generated';`,
    `import { ${e.name}FormService } from '../services/${e.kebab}-form.service.generated';`,
    `import { ${c}_VALIDATORS } from '../validators/${e.kebab}.schema.generated';`,
    '',
    `describe('${e.name} form', () => {`,
    `  const form = () => TestBed.inject(${e.name}FormService).create();`,
    '',
    "  it('starts empty and invalid only where a value is required', () => {",
    '    const f = form();',
    required ? `    expect(f.controls.${required.name}.hasError('required')).toBe(true);` : '    expect(f.valid).toBe(true);',
    `    expect(Object.keys(${c}_VALIDATORS).sort()).toEqual(Object.keys(empty${e.name}FormValue()).sort());`,
    '  });',
    long ? lines(
      '',
      "  it('enforces the API\\'s length limits', () => {",
      '    const f = form();',
      `    f.controls.${long.name}.setValue('x'.repeat(${(long.maxLength ?? 255) + 1}));`,
      `    expect(f.controls.${long.name}.hasError('maxlength')).toBe(true);`,
      '  });',
    ) : undefined,
    canCreate(e) && values.length ? lines(
      '',
      "  it('maps valid form values to a create body', () => {",
      '    const f = form();',
      `    f.patchValue({`,
      ...values.map(v => '  ' + v),
      '    });',
      ...sample.filter(f => f.required && exampleValue(f.example) !== undefined).map(f => `    expect(f.controls.${f.name}.valid).toBe(true);`),
      ...(references(e).some(r => r.required && !isMany(r)) || editable(e).some(f => f.required && !sample.includes(f) && controlOf(f) !== 'checkbox' && controlOf(f) !== 'enum-list')
        ? ['    // Required references or values without a fixed example are not filled here; the mapping is covered by E2E.']
        : [`    const body = toCreate${e.name}(f.getRawValue());`, ...sample.filter(f => controlOf(f) !== 'datetime').slice(0, 3).map(f => `    expect(body.${f.name}).toEqual(${JSON.stringify(exampleValue(f.example))});`)]),
      '  });',
    ) : undefined,
    '});',
  ));
}
