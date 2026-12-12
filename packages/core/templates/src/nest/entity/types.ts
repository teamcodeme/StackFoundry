import type { EntityModel, FieldModel, ProjectModel, RelationModel } from '../model.js';
import { q } from '../shared/code.js';

/** Relative path from an entity sub-folder (models/, dto/, ...) to apps/api/src. */
export const SRC = '../../../../../';
/** Relative path from the entity folder itself to apps/api/src. */
export const SRC_FROM_ENTITY = '../../../../';
/** From an entity sub-folder to the domain enums folder. */
export const ENUMS = '../../../enums/';

export const enumImport = (name: string, kebab: string) => `import { ${name} } from '${ENUMS}${kebab}.enum.generated.js';`;

export function enumsUsed(e: EntityModel, m: ProjectModel): { name: string; kebab: string }[] {
  const names = [...new Set(e.fields.filter(f => f.enumName).map(f => f.enumName!))].sort();
  return names.map(n => ({ name: n, kebab: m.enums.find(x => x.name === n)!.kebab }));
}

/** Type of the property in request DTOs (wire format). */
export function dtoType(f: FieldModel): string {
  switch (f.kind) {
    case 'instant': case 'zonedDateTime': case 'blob': case 'imageBlob': return 'string';
    case 'json': return 'unknown';
    default: return f.tsType;
  }
}

export const isDateTime = (f: FieldModel) => f.kind === 'instant' || f.kind === 'zonedDateTime';
export const isBinary = (f: FieldModel) => f.kind === 'blob' || f.kind === 'imageBlob';

/** class-validator decorators for one request DTO property (namespace import `v`). */
export function validators(f: FieldModel): string[] {
  const out: string[] = [];
  const each = f.kind === 'list' ? ', { each: true }' : '';
  const listElement = f.kind === 'list' ? f.tsType.replace(/\[\]$/, '') : '';
  switch (f.kind) {
    case 'string': case 'text':
      out.push('@v.IsString()');
      if (f.minLength !== undefined) out.push(`@v.MinLength(${f.minLength})`);
      out.push(`@v.MaxLength(${f.maxLength ?? (f.kind === 'text' ? 1_000_000 : 255)})`);
      if (f.pattern !== undefined) out.push(`@v.Matches(new RegExp(${q(f.pattern)}))`);
      break;
    case 'integer': case 'long':
      out.push('@v.IsInt()');
      out.push(`@v.Min(${f.min ?? (f.kind === 'integer' ? '-2147483648' : 'Number.MIN_SAFE_INTEGER')})`);
      out.push(`@v.Max(${f.max ?? (f.kind === 'integer' ? '2147483647' : 'Number.MAX_SAFE_INTEGER')})`);
      break;
    case 'float': case 'double':
      out.push('@v.IsNumber({ allowNaN: false, allowInfinity: false })');
      if (f.min !== undefined) out.push(`@v.Min(${f.min})`);
      if (f.max !== undefined) out.push(`@v.Max(${f.max})`);
      break;
    case 'decimal':
      out.push("@v.Matches(/^-?\\d{1,30}(\\.\\d{1,30})?$/, { message: '$property must be a decimal number in a string' })");
      break;
    case 'boolean': out.push('@v.IsBoolean()'); break;
    case 'date': out.push("@v.Matches(/^\\d{4}-\\d{2}-\\d{2}$/, { message: '$property must be a date (YYYY-MM-DD)' })", '@v.IsISO8601({ strict: true })'); break;
    case 'time': out.push("@v.Matches(/^([01]\\d|2[0-3]):[0-5]\\d(:[0-5]\\d(\\.\\d{1,6})?)?$/, { message: '$property must be a time (HH:mm[:ss])' })"); break;
    case 'instant': case 'zonedDateTime': out.push('@v.IsISO8601({ strict: true, strictSeparator: true })'); break;
    case 'duration': out.push("@v.Matches(/^P(?!$)(\\d+Y)?(\\d+M)?(\\d+W)?(\\d+D)?(T(?=\\d)(\\d+H)?(\\d+M)?(\\d+(\\.\\d+)?S)?)?$/, { message: '$property must be an ISO-8601 duration' })", '@v.MaxLength(64)'); break;
    case 'uuid': out.push("@v.IsUUID('all')"); break;
    case 'json': out.push('@v.Allow()'); break;
    case 'blob': case 'imageBlob': out.push('@v.IsBase64()'); break;
    case 'enum': out.push(`@v.IsEnum(${f.enumName})`); break;
    case 'list':
      out.push('@v.IsArray()', '@v.ArrayMaxSize(1000)');
      if (f.enumName) out.push(`@v.IsEnum(${f.enumName}${each})`);
      else if (listElement === 'string') out.push(`@v.IsString(${each.slice(2)})`, `@v.MaxLength(${f.maxLength ?? 255}${each})`);
      else if (listElement === 'number') out.push(`@v.IsNumber({ allowNaN: false, allowInfinity: false }${each})`);
      else if (listElement === 'boolean') out.push(`@v.IsBoolean(${each.slice(2)})`);
      break;
  }
  return out;
}

/** OpenAPI property options for @api.ApiProperty / ApiPropertyOptional. */
export function apiProperty(f: FieldModel, required: boolean): string {
  const o = f.openapi;
  const parts: string[] = [];
  for (const [k, v] of Object.entries(o)) {
    if (k === 'enum' && f.enumName) { parts.push(`enum: ${f.enumName}`, `enumName: ${q(f.enumName)}`); continue; }
    if (k === 'items' && f.enumName) { parts.push(`enum: ${f.enumName}`, `enumName: ${q(f.enumName)}`, 'isArray: true'); continue; }
    if (k === 'type' && f.kind === 'list') { parts.push("type: 'array'"); continue; }
    if (k === 'nullable' || k === '$ref') continue;
    if (k === 'type' && f.kind === 'json') { parts.push('type: Object'); continue; }
    parts.push(`${k}: ${JSON.stringify(v)}`);
  }
  if (f.doc) parts.push(`description: ${q(f.doc)}`);
  return `@api.${required ? 'ApiProperty' : 'ApiPropertyOptional'}({ ${parts.join(', ')} })`;
}

export const ownerSingle = (r: RelationModel) => r.side === 'many-to-one' || r.side === 'one-to-one-owner';
export const ownerMany = (r: RelationModel) => r.side === 'many-to-many-owner';
export const entityImportPath = (fromSameEntity: boolean, kebab: string) => fromSameEntity ? `./${kebab}.entity.generated.js` : `../../${kebab}/models/${kebab}.entity.generated.js`;
