/**
 * Entity screens for React in the CRUDForge feature structure (planEntityLayout, React): services (the SDK client),
 * validators, hooks, routing, components/presentation/{list,detail,card}, components/forms/{form,form-page},
 * components/interaction/{actions,filter}, custom/ and testing/. Models, constants and mappers are framework-free and
 * shared with the Angular templates.
 */
import type { EntityModel, FieldModel, ProjectModel, RelationModel } from '../../nest/model.js';
import { GENERATED_TS, file, lines, q } from '../../nest/shared/code.js';
import {
  ENTITY_FROM_COMPONENT, SIBLING_FROM_COMPONENT, SRC_FROM_COMPONENT, SRC_FROM_SUB, constName as C, contractsModule, controlOf,
  editable, exampleValue, filterFields, humanize, isMany, listFields, references, sdkProperty, titleField,
} from '../view.js';

const canCreate = (e: EntityModel) => e.actions.includes('create');
/** Entities with field policies (ADR 0021): their screens follow GET /api/account's field access. */
const policed = (e: EntityModel) => e.fields.some(f => f.access);
const canUpdate = (e: EntityModel) => e.actions.includes('update');
const canDelete = (e: EntityModel) => e.actions.includes('delete');
const enumsOf = (e: EntityModel) => [...new Set(editable(e).filter(f => f.enumName).map(f => f.enumName!))].sort();
const enumConst = (name: string) => `${name.toUpperCase()}_VALUES`;
const api = (e: EntityModel) => `${e.camel}Api`;

let ENTITIES: ReadonlyMap<string, EntityModel> = new Map();
/** Called by the renderer before rendering a project, so relations know their targets' routes and folders. */
export function useReactProject(m: ProjectModel): void {
  ENTITIES = new Map(m.entities.map(e => [e.name, e]));
}
const target = (r: RelationModel) => ENTITIES.get(r.target);
const targetResource = (r: RelationModel) => target(r)?.resource ?? r.targetKebab;
const targetKebab = (r: RelationModel) => target(r)?.kebab ?? r.targetKebab;
const targetCamel = (r: RelationModel) => target(r)?.camel ?? r.target.charAt(0).toLowerCase() + r.target.slice(1);

/* ------------------------------------------------------------------ non-visual */

/** services/<entity>.api.generated.ts — the typed SDK client for this entity. */
export function entityApiFile(e: EntityModel): string {
  return file(lines(
    GENERATED_TS,
    `// /api/${e.resource} through the typed SDK (packages/contracts): same origin, token and tenant handled by core/api.`,
    `import { sdk } from '${SRC_FROM_SUB}core/api/api.generated';`,
    '',
    `export const ${api(e)} = sdk.${sdkProperty(e)};`,
  ));
}

/** validators/<entity>.schema.generated.ts — the same constraints the API enforces, for early feedback. */
export function validatorsFile(e: EntityModel): string {
  const c = C(e);
  const rules = (f: FieldModel): string[] => {
    const out: string[] = [];
    if (f.required && controlOf(f) !== 'checkbox' && controlOf(f) !== 'enum-list') out.push('required');
    switch (f.kind) {
      case 'string': case 'text':
        if (f.minLength !== undefined) out.push(`minLength(${f.minLength})`);
        out.push(`maxLength(${f.maxLength ?? (f.kind === 'text' ? 1_000_000 : 255)})`);
        if (f.pattern !== undefined) out.push(`pattern(new RegExp(${q(f.pattern)}))`);
        break;
      case 'integer': case 'long':
        out.push('integer', `min(${f.min ?? (f.kind === 'integer' ? '-2147483648' : 'Number.MIN_SAFE_INTEGER')})`, `max(${f.max ?? (f.kind === 'integer' ? '2147483647' : 'Number.MAX_SAFE_INTEGER')})`);
        break;
      case 'float': case 'double':
        out.push('finite');
        if (f.min !== undefined) out.push(`min(${f.min})`);
        if (f.max !== undefined) out.push(`max(${f.max})`);
        break;
      case 'decimal':
        out.push('decimal');
        if (f.min !== undefined) out.push(`decimalMin(${q(f.min)})`);
        if (f.max !== undefined) out.push(`decimalMax(${q(f.max)})`);
        break;
      case 'date': out.push("pattern(/^\\d{4}-\\d{2}-\\d{2}$/, 'A date (YYYY-MM-DD).')"); break;
      case 'time': out.push("pattern(/^([01]\\d|2[0-3]):[0-5]\\d(:[0-5]\\d(\\.\\d{1,6})?)?$/, 'A time (HH:MM:SS).')"); break;
      case 'duration': out.push("pattern(/^P(?!$)(\\d+Y)?(\\d+M)?(\\d+W)?(\\d+D)?(T(?=\\d)(\\d+H)?(\\d+M)?(\\d+(\\.\\d+)?S)?)?$/, 'An ISO-8601 duration such as P1DT2H.')", 'maxLength(64)'); break;
      case 'uuid': out.push("pattern(/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/, 'A UUID.')"); break;
      case 'json': out.push(`json(${f.maxBytes ?? 65_536})`); break;
      case 'blob': case 'imageBlob': out.push(`maxBase64Bytes(${f.maxBytes ?? 1_048_576})`); break;
      case 'list': out.push(controlOf(f) === 'enum-list' ? 'maxItems(1000)' : 'maxLines(1000)'); break;
    }
    return out;
  };
  const entries = [
    ...editable(e).flatMap(f => [`  ${f.name}: [${rules(f).join(', ')}],`, ...(f.kind === 'imageBlob' ? [`  ${f.name}ContentType: [pattern(/^image\\/(png|jpeg|gif|webp)$/, 'A PNG, JPEG, GIF or WebP image.')],`] : [])]),
    ...references(e).map(r => `  ${r.dtoProperty}: [${r.required && !isMany(r) ? 'required' : ''}],`),
  ];
  const used = ['required', 'minLength', 'maxLength', 'pattern', 'min', 'max', 'integer', 'finite', 'decimal', 'decimalMin', 'decimalMax', 'json', 'maxBase64Bytes', 'maxItems', 'maxLines']
    .filter(name => entries.some(line => new RegExp(`[\\[ ]${name}\\b`).test(line)));
  return file(lines(
    GENERATED_TS,
    `// Client-side checks for ${e.name}. The API validates again; these only give feedback before a round trip.`,
    `import { ${['type Rule', ...used, 'validate'].join(', ')} } from '${SRC_FROM_SUB}shared/base/rules.generated';`,
    `import type { ${e.name}FormValue } from '../models/${e.kebab}.model.generated';`,
    '',
    `export const ${c}_RULES: { readonly [K in keyof ${e.name}FormValue]: readonly Rule[] } = {`,
    ...entries,
    '};',
    '',
    `export const validate${e.name} = (value: ${e.name}FormValue) => validate(value, ${c}_RULES);`,
  ));
}

/** hooks/use-<entity>.generated.ts */
export function hooksFile(e: EntityModel, m: ProjectModel): string {
  return file(lines(
    GENERATED_TS,
    `import type { ${e.name}ListQuery } from '${contractsModule(m)}';`,
    `import { type ListState, writeListState } from '${SRC_FROM_SUB}shared/base/list-query.generated';`,
    `import { useAsync } from '${SRC_FROM_SUB}shared/base/use-async.generated';`,
    `import { ${api(e)} } from '../services/${e.kebab}.api.generated';`,
    '',
    `/** One page of ${humanize(e.resource).toLowerCase()} for the list state (paging, sort, filters). */`,
    `export function use${e.name}List(state: ListState) {`,
    `  const query: ${e.name}ListQuery = {`,
    '    page: state.page,',
    '    size: state.size,',
    `    sort: state.sort as ${e.name}ListQuery['sort'],`,
    `    filters: state.filters as ${e.name}ListQuery['filters'],`,
    '  };',
    `  return useAsync(signal => ${api(e)}.list(query, { signal }), [writeListState(state).toString()]);`,
    '}',
    '',
    `export function use${e.name}(id: string) {`,
    `  return useAsync(signal => ${api(e)}.get(id, { signal }), [id]);`,
    '}',
  ));
}

/** routing/<entity>.routes.generated.tsx */
export function routesFile(e: EntityModel): string {
  const k = e.kebab;
  return file(lines(
    GENERATED_TS,
    "import type { RouteObject } from 'react-router';",
    `import { ${e.name}List } from '../components/presentation/list/${k}-list.generated';`,
    `import { ${e.name}Detail } from '../components/presentation/detail/${k}-detail.generated';`,
    canCreate(e) || canUpdate(e) ? `import { ${e.name}FormPage } from '../components/forms/form-page/${k}-form-page.generated';` : undefined,
    '',
    `export const ${e.camel}Routes: RouteObject[] = [`,
    '  {',
    `    path: ${q(e.resource)},`,
    '    children: [',
    `      { index: true, element: <${e.name}List /> },`,
    canCreate(e) ? `      { path: 'new', element: <${e.name}FormPage /> },` : undefined,
    `      { path: ':id', element: <${e.name}Detail /> },`,
    canUpdate(e) ? `      { path: ':id/edit', element: <${e.name}FormPage /> },` : undefined,
    '    ],',
    '  },',
    '];',
  ));
}

/** testing/<entity>.generated.spec.tsx — validators, mapper round trip and a render of the form. */
export function specFile(e: EntityModel): string {
  const c = C(e);
  const sample = editable(e).filter(f => f.example !== undefined && controlOf(f) !== 'json' && f.kind !== 'list');
  const required = editable(e).find(f => f.required && !['checkbox', 'enum-list'].includes(controlOf(f)));
  const long = editable(e).find(f => f.kind === 'string');
  const values = sample.map(f => {
    const value = exampleValue(f.example);
    return value === undefined ? undefined : `    ${f.name}: ${JSON.stringify(value)},`;
  }).filter((x): x is string => x !== undefined);
  const refsRequired = references(e).some(r => r.required && !isMany(r)) || editable(e).some(f => f.required && !sample.includes(f) && controlOf(f) !== 'checkbox' && controlOf(f) !== 'enum-list');
  const refs = references(e);
  return file(lines(
    GENERATED_TS,
    "import { act } from 'react';",
    "import { createRoot } from 'react-dom/client';",
    "import { describe, expect, it } from 'vitest';",
    `import { empty${e.name}FormValue${canCreate(e) && values.length && !refsRequired ? `, toCreate${e.name}` : ''} } from '../mappers/${e.kebab}.mapper.generated';`,
    `import { ${c}_RULES, validate${e.name} } from '../validators/${e.kebab}.schema.generated';`,
    `import { ${c}_FIELD_LABELS } from '../constants/${e.kebab}.constants.generated';`,
    `import { ${e.name}Form } from '../components/forms/form/${e.kebab}-form.generated';`,
    canCreate(e) && values.length ? `import type { ${e.name}FormValue } from '../models/${e.kebab}.model.generated';` : undefined,
    '',
    '(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;',
    '',
    `describe('${e.name} form', () => {`,
    "  it('starts empty and invalid only where a value is required', () => {",
    `    const errors = validate${e.name}(empty${e.name}FormValue());`,
    required ? `    expect(errors.${required.name}).toBe('Required.');` : '    expect(errors).toEqual({});',
    `    expect(Object.keys(${c}_RULES).sort()).toEqual(Object.keys(empty${e.name}FormValue()).sort());`,
    '  });',
    long ? lines(
      '',
      "  it('enforces the API\\'s length limits', () => {",
      `    const errors = validate${e.name}({ ...empty${e.name}FormValue(), ${long.name}: 'x'.repeat(${(long.maxLength ?? 255) + 1}) });`,
      `    expect(errors.${long.name}).toMatch(/At most/);`,
      '  });',
    ) : undefined,
    canCreate(e) && values.length ? lines(
      '',
      "  it('accepts the example values and maps them to a create body', () => {",
      `    const value: ${e.name}FormValue = { ...empty${e.name}FormValue(),`,
      ...values.map(v => '  ' + v),
      '    };',
      `    const errors = validate${e.name}(value);`,
      ...sample.filter(f => f.required && exampleValue(f.example) !== undefined).map(f => `    expect(errors.${f.name}).toBeUndefined();`),
      ...(refsRequired
        ? ['    // Required references or values without a fixed example are not filled here; the mapping is covered by E2E.']
        : [`    const body = toCreate${e.name}(value);`, ...sample.filter(f => controlOf(f) !== 'datetime').slice(0, 3).map(f => `    expect(body.${f.name}).toEqual(${JSON.stringify(exampleValue(f.example))});`)]),
      '  });',
    ) : undefined,
    '',
    "  it('renders a labelled control for every field', async () => {",
    "    const host = document.createElement('div');",
    '    const root = createRoot(host);',
    `    await act(async () => root.render(<${e.name}Form value={empty${e.name}FormValue()} errors={{}} onChange={() => undefined}${refs.map(r => ` ${r.name}Options={[]}`).join('')} />));`,
    "    const labels = [...host.querySelectorAll('label')].map(label => label.textContent);",
    `    for (const label of Object.values(${c}_FIELD_LABELS)) expect(labels).toContain(label);`,
    '    for (const label of host.querySelectorAll(\'label\')) expect(host.querySelector(`#${CSS.escape(label.htmlFor)}`)).not.toBeNull();',
    '    await act(async () => root.unmount());',
    '  });',
    '});',
  ));
}

/* ------------------------------------------------------------------ display helpers */

/** JSX that shows one field of `row` read-only. */
function show(f: FieldModel, row: string): string {
  const v = `${row}.${f.name}`;
  switch (f.kind) {
    case 'boolean': return `{${v} === null ? '' : ${v} ? 'Yes' : 'No'}`;
    case 'instant': case 'zonedDateTime': return `{formatInstant(${v})}`;
    case 'json': return `<pre>{formatJson(${v})}</pre>`;
    case 'blob': return `{${v} ? 'File attached' : ''}`;
    case 'imageBlob': return `{imageSrc(${row}.${f.name}ContentType, ${v}) && <img className="sf-thumb" src={imageSrc(${row}.${f.name}ContentType, ${v})} alt=${JSON.stringify(humanize(f.name))} />}`;
    case 'list': return `{${v}?.join(', ')}`;
    default: return `{${v}}`;
  }
}
const formatHelpers = (fields: readonly FieldModel[]) => [
  fields.some(f => f.kind === 'instant' || f.kind === 'zonedDateTime') ? 'formatInstant' : '',
  fields.some(f => f.kind === 'json') ? 'formatJson' : '',
  fields.some(f => f.kind === 'imageBlob') ? 'imageSrc' : '',
].filter(Boolean);

function showRelation(r: RelationModel, row: string): string {
  const v = `${row}.${r.name}`;
  const label = (x: string) => (r.displayField && r.displayField !== 'id' ? `String(${x}.${r.displayField} ?? ${x}.id)` : `${x}.id`);
  const link = (x: string) => `<Link to={'/${targetResource(r)}/' + encodeURIComponent(${x}.id)}>{${label(x)}}</Link>`;
  return isMany(r)
    ? `{${v}.map((ref, i) => <span key={ref.id}>{i > 0 && ', '}${link('ref')}</span>)}`
    : `{${v} && ${link(v)}}`;
}

const header = (k: string, extra: readonly (string | undefined)[]) => lines(GENERATED_TS, ...extra.filter(Boolean) as string[]);

/* ------------------------------------------------------------------ list, card, detail */

export function listTsx(e: EntityModel, m: ProjectModel): string {
  const c = C(e);
  const k = e.kebab;
  const cols = listFields(e);
  const first = cols[0];
  const fmt = formatHelpers(cols);
  const sortable = (f: FieldModel) => f.sortable;
  return file(lines(
    header(k, [
      "import { useMemo } from 'react';",
      `import { Link, useSearchParams } from '${SRC_FROM_COMPONENT}core/navigation/router.generated';`,
      `import { problemMessage } from '${contractsModule(m)}';`,
      canCreate(e) ? `import { Can } from '${SRC_FROM_COMPONENT}core/auth/can.generated';` : undefined,
      `import { type ListState, nextSort, readListState, writeListState } from '${SRC_FROM_COMPONENT}shared/base/list-query.generated';`,
      `import { useTitle } from '${SRC_FROM_COMPONENT}shared/base/use-title.generated';`,
      fmt.length ? `import { ${fmt.join(', ')} } from '${SRC_FROM_COMPONENT}shared/base/format.generated';` : undefined,
      `import { Pager } from '${SRC_FROM_COMPONENT}shared/ui/pager.generated';`,
      `import { ${[`${c}_DEFAULT_PAGE_SIZE`, `${c}_FIELD_LABELS`, ...(canCreate(e) ? [`${c}_LABEL`, `${c}_PERMISSIONS`] : []), `${c}_PLURAL_LABEL`, `${c}_ROUTE`, `${c}_SORTABLE`].join(', ')} } from '${ENTITY_FROM_COMPONENT}constants/${k}.constants.generated';`,
      `import { use${e.name}List } from '${ENTITY_FROM_COMPONENT}hooks/use-${k}.generated';`,
      `import { ${e.name}Card } from '../card/${k}-card.generated';`,
      `import { ${e.name}Filter } from '../../interaction/filter/${k}-filter.generated';`,
    ]),
    '',
    `export function ${e.name}List() {`,
    `  useTitle(${c}_PLURAL_LABEL);`,
    '  const [params, setParams] = useSearchParams();',
    `  const state = useMemo(() => readListState(params, ${c}_DEFAULT_PAGE_SIZE, ${c}_SORTABLE), [params]);`,
    `  const { data, error, loading } = use${e.name}List(state);`,
    '  const update = (next: ListState) => setParams(writeListState(next));',
    "  const ariaSort = (field: string) => (state.sort === field + ',asc' ? 'ascending' : state.sort === field + ',desc' ? 'descending' : undefined);",
    '',
    '  return (',
    '    <main className="sf-page">',
    `      <h1>{${c}_PLURAL_LABEL}</h1>`,
    canCreate(e) ? lines(
      '      <div className="sf-actions">',
      `        <Can permission={${c}_PERMISSIONS.create}><Link className="sf-button primary" to={${c}_ROUTE + '/new'}>New {${c}_LABEL.toLowerCase()}</Link></Can>`,
      '      </div>',
    ) : undefined,
    `      <${e.name}Filter filters={state.filters} onChange={filters => update({ ...state, page: 0, filters })} />`,
    '      {loading && <div className="sf-loading" role="progressbar" aria-label="Loading" />}',
    '      {Boolean(error) && <p className="sf-error" role="alert">{problemMessage(error)}</p>}',
    `      {data && data.items.length === 0 && <p className="sf-muted">No {${c}_PLURAL_LABEL.toLowerCase()} found.</p>}`,
    '      {data && data.items.length > 0 && (',
    '        <>',
    '          <table className="sf-table">',
    '            <thead>',
    '              <tr>',
    cols.length === 0 ? '                <th scope="col">Record</th>' : undefined,
    ...cols.map(f => sortable(f)
      ? `                <th scope="col" aria-sort={ariaSort(${q(f.name)})}><button type="button" onClick={() => update({ ...state, page: 0, sort: nextSort(state.sort, ${q(f.name)}) })}>{${c}_FIELD_LABELS.${f.name}}</button></th>`
      : `                <th scope="col">{${c}_FIELD_LABELS.${f.name}}</th>`),
    '              </tr>',
    '            </thead>',
    '            <tbody>',
    '              {data.items.map(row => (',
    '                <tr key={row.id}>',
    cols.length === 0 ? `                  <td><Link to={${c}_ROUTE + '/' + encodeURIComponent(row.id)}>Open</Link></td>` : undefined,
    ...cols.map(f => f === first
      ? `                  <td><Link to={${c}_ROUTE + '/' + encodeURIComponent(row.id)}>${f.kind === 'boolean' || f.kind === 'imageBlob' ? 'Open' : show(f, 'row').replace(/^\{(.*)\}$/s, '{$1 ?? \'(empty)\'}')}</Link>${f.kind === 'boolean' ? ' ' + show(f, 'row') : ''}</td>`
      : `                  <td>${show(f, 'row')}</td>`),
    '                </tr>',
    '              ))}',
    '            </tbody>',
    '          </table>',
    `          <div className="sf-cards">{data.items.map(row => <${e.name}Card key={row.id} item={row} />)}</div>`,
    '        </>',
    '      )}',
    '      {data && <Pager page={state.page} size={state.size} total={data.total} onPage={page => update({ ...state, page })} />}',
    '    </main>',
    '  );',
    '}',
  ));
}

export function cardTsx(e: EntityModel): string {
  const c = C(e);
  const k = e.kebab;
  const title = titleField(e);
  const rest = listFields(e).filter(f => f !== title).slice(0, 3);
  const fmt = formatHelpers(rest);
  return file(lines(
    header(k, [
      `import { Link } from '${SRC_FROM_COMPONENT}core/navigation/router.generated';`,
      fmt.length ? `import { ${fmt.join(', ')} } from '${SRC_FROM_COMPONENT}shared/base/format.generated';` : undefined,
      `import { type ${e.name} } from '${ENTITY_FROM_COMPONENT}models/${k}.model.generated';`,
      `import { ${[...(rest.length ? [`${c}_FIELD_LABELS`] : []), `${c}_LABEL`, `${c}_ROUTE`].join(', ')} } from '${ENTITY_FROM_COMPONENT}constants/${k}.constants.generated';`,
    ]),
    '',
    `/** A compact ${humanize(e.name).toLowerCase()} for narrow screens and lists of cards. */`,
    `export function ${e.name}Card({ item }: { readonly item: ${e.name} }) {`,
    '  return (',
    '    <article className="sf-card">',
    `      <h2><Link to={${c}_ROUTE + '/' + encodeURIComponent(item.id)}>${title && !['boolean', 'imageBlob', 'json', 'blob', 'list'].includes(title.kind) ? `{String(item.${title.name} ?? ${c}_LABEL)}` : `{${c}_LABEL}`}</Link></h2>`,
    rest.length ? lines(
      '      <dl className="sf-details">',
      ...rest.map(f => `        <dt>{${c}_FIELD_LABELS.${f.name}}</dt><dd>${show(f, 'item')}</dd>`),
      '      </dl>',
    ) : undefined,
    '    </article>',
    '  );',
    '}',
  ));
}

export function detailTsx(e: EntityModel, m: ProjectModel): string {
  const c = C(e);
  const k = e.kebab;
  const fields = e.fields.filter(f => !f.version);
  const rels = e.relations.filter(r => r.side === 'many-to-one' || r.side === 'one-to-one-owner' || r.side === 'many-to-many-owner');
  const fmt = formatHelpers(fields);
  const labelled = new Set(editable(e).map(f => f.name));
  return file(lines(
    header(k, [
      `import { Link, useNavigate, useParams } from '${SRC_FROM_COMPONENT}core/navigation/router.generated';`,
      `import { problemMessage } from '${contractsModule(m)}';`,
      `import { useTitle } from '${SRC_FROM_COMPONENT}shared/base/use-title.generated';`,
      fmt.length ? `import { ${fmt.join(', ')} } from '${SRC_FROM_COMPONENT}shared/base/format.generated';` : undefined,
      `import { ${[`${c}_FIELD_LABELS`, `${c}_LABEL`, `${c}_PLURAL_LABEL`, `${c}_ROUTE`].join(', ')} } from '${ENTITY_FROM_COMPONENT}constants/${k}.constants.generated';`,
      `import { use${e.name} } from '${ENTITY_FROM_COMPONENT}hooks/use-${k}.generated';`,
      `import { ${e.name}Actions } from '../../interaction/actions/${k}-actions.generated';`,
    ]),
    '',
    `export function ${e.name}Detail() {`,
    "  const { id = '' } = useParams();",
    '  const navigate = useNavigate();',
    `  useTitle(${c}_LABEL);`,
    `  const { data, error, loading } = use${e.name}(id);`,
    '',
    '  return (',
    '    <main className="sf-page">',
    `      <div className="sf-actions"><Link className="sf-button" to={${c}_ROUTE}>Back to {${c}_PLURAL_LABEL.toLowerCase()}</Link></div>`,
    `      <h1>{${c}_LABEL}</h1>`,
    '      {loading && <div className="sf-loading" role="progressbar" aria-label="Loading" />}',
    '      {Boolean(error) && <p className="sf-error" role="alert">{problemMessage(error)}</p>}',
    '      {data && (',
    '        <>',
    `          <${e.name}Actions item={data} onDeleted={() => navigate(${c}_ROUTE, { replace: true })} />`,
    '          <dl className="sf-details">',
    ...fields.map(f => `            <dt>${labelled.has(f.name) ? `{${c}_FIELD_LABELS.${f.name}}` : humanize(f.name)}</dt><dd>${show(f, 'data').replace('className="sf-thumb"', 'className="sf-image"')}</dd>`),
    ...rels.map(r => `            <dt>${humanize(r.name)}</dt><dd>${showRelation(r, 'data')}</dd>`),
    '          </dl>',
    '        </>',
    '      )}',
    '    </main>',
    '  );',
    '}',
  ));
}

/* ------------------------------------------------------------------ interaction */

export function actionsTsx(e: EntityModel, m: ProjectModel): string {
  const c = C(e);
  const k = e.kebab;
  const del = canDelete(e);
  return file(lines(
    header(k, [
      del ? "import { useState } from 'react';" : undefined,
      `import { Link } from '${SRC_FROM_COMPONENT}core/navigation/router.generated';`,
      del ? `import { problemMessage } from '${contractsModule(m)}';` : undefined,
      `import { Can } from '${SRC_FROM_COMPONENT}core/auth/can.generated';`,
      del ? `import { ConfirmDialog } from '${SRC_FROM_COMPONENT}shared/ui/confirm-dialog.generated';` : undefined,
      `import { type ${e.name} } from '${ENTITY_FROM_COMPONENT}models/${k}.model.generated';`,
      `import { ${[`${c}_LABEL`, `${c}_PERMISSIONS`, `${c}_ROUTE`].join(', ')} } from '${ENTITY_FROM_COMPONENT}constants/${k}.constants.generated';`,
      del ? `import { ${api(e)} } from '${ENTITY_FROM_COMPONENT}services/${k}.api.generated';` : undefined,
    ]),
    '',
    `/** Edit and delete for one ${humanize(e.name).toLowerCase()}, shown only when the account may do them (the API checks again). */`,
    `export function ${e.name}Actions({ item, onDeleted }: { readonly item: ${e.name}; readonly onDeleted: () => void }) {`,
    del ? lines(
      '  const [confirming, setConfirming] = useState(false);',
      '  const [busy, setBusy] = useState(false);',
      '  const [error, setError] = useState<string | null>(null);',
      '',
      '  const close = async (confirmed: boolean) => {',
      '    setConfirming(false);',
      '    if (!confirmed) return;',
      '    setBusy(true);',
      '    setError(null);',
      '    try {',
      `      await ${api(e)}.remove(item.id);`,
      '      onDeleted();',
      '    } catch (err) {',
      '      setError(problemMessage(err));',
      '    } finally {',
      '      setBusy(false);',
      '    }',
      '  };',
    ) : '  void onDeleted;',
    '',
    '  return (',
    '    <div className="sf-actions">',
    canUpdate(e) ? `      <Can permission={${c}_PERMISSIONS.update}><Link className="sf-button" to={${c}_ROUTE + '/' + encodeURIComponent(item.id) + '/edit'}>Edit</Link></Can>` : `      {/* ${c}_ROUTE: ${e.name} is read-only through the API. */}`,
    del ? lines(
      `      <Can permission={${c}_PERMISSIONS.delete}><button className="sf-button danger" type="button" disabled={busy} onClick={() => setConfirming(true)}>Delete</button></Can>`,
      '      {error && <p className="sf-error" role="alert">{error}</p>}',
      `      <ConfirmDialog open={confirming} title={'Delete ' + ${c}_LABEL.toLowerCase() + '?'} message="This cannot be undone." confirm="Delete" onClose={confirmed => void close(confirmed)} />`,
    ) : undefined,
    '    </div>',
    '  );',
    '}',
  ));
}

export function filterTsx(e: EntityModel, m: ProjectModel): string {
  const c = C(e);
  const k = e.kebab;
  const fields = filterFields(e);
  const enums = [...new Set(fields.filter(x => x.field.enumName).map(x => x.field.enumName!))].sort();
  return file(lines(
    header(k, [
      fields.length ? "import { type FormEvent, useEffect, useState } from 'react';" : undefined,
      enums.length ? `import { ${enums.map(enumConst).join(', ')} } from '${contractsModule(m)}';` : undefined,
      fields.length ? `import { ${c}_FIELD_LABELS } from '${ENTITY_FROM_COMPONENT}constants/${k}.constants.generated';` : undefined,
    ]),
    '',
    'export interface FilterProps {',
    '  readonly filters: Readonly<Record<string, string>>;',
    '  readonly onChange: (filters: Record<string, string>) => void;',
    '}',
    '',
    fields.length === 0
      ? lines(`/** ${e.name} has no text, enum or boolean fields to filter on. */`, `export function ${e.name}Filter(_props: FilterProps) {`, '  return null;', '}')
      : lines(
        `export function ${e.name}Filter({ filters, onChange }: FilterProps) {`,
        '  const [draft, setDraft] = useState<Record<string, string>>({ ...filters });',
        '  useEffect(() => setDraft({ ...filters }), [filters]);',
        '  const set = (key: string, value: string) => setDraft(d => ({ ...d, [key]: value }));',
        '  const submit = (event: FormEvent<HTMLFormElement>) => {',
        '    event.preventDefault();',
        "    onChange(Object.fromEntries(Object.entries(draft).filter(([, v]) => v.trim() !== '')));",
        '  };',
        '',
        '  return (',
        `    <form className="sf-filter" role="search" aria-label={'Filter ' + ${q(humanize(e.resource).toLowerCase())}} onSubmit={submit}>`,
        ...fields.map(({ field: f, op }) => {
          const key = q(`${f.name}.${op}`);
          const id = `${k}-filter-${f.name}`;
          const label = `<label htmlFor="${id}">{${c}_FIELD_LABELS.${f.name}}</label>`;
          if (f.kind === 'boolean') return `      <div className="sf-field">${label}<select id="${id}" value={draft[${key}] ?? ''} onChange={e => set(${key}, e.target.value)}><option value="">Any</option><option value="true">Yes</option><option value="false">No</option></select></div>`;
          if (f.enumName) return `      <div className="sf-field">${label}<select id="${id}" value={draft[${key}] ?? ''} onChange={e => set(${key}, e.target.value)}><option value="">Any</option>{${enumConst(f.enumName)}.map(v => <option key={v} value={v}>{v}</option>)}</select></div>`;
          return `      <div className="sf-field">${label}<input id="${id}" type="search" maxLength={255} value={draft[${key}] ?? ''} onChange={e => set(${key}, e.target.value)} /></div>`;
        }),
        '      <button className="sf-button" type="submit">Search</button>',
        '      <button className="sf-button" type="button" onClick={() => { setDraft({}); onChange({}); }}>Clear</button>',
        '    </form>',
        '  );',
        '}',
      ),
  ));
}

/* ------------------------------------------------------------------ forms */

/** The control for one field, inside <Field>{a11y => ...}</Field>. */
function control(e: EntityModel, f: FieldModel): string {
  const n = f.name;
  const v = `value.${n}`;
  const set = (expr: string) => `onChange={ev => onChange(${q(n)}, ${expr})}`;
  const text = `value={${v} ?? ''} ${set("ev.target.value")}`;
  const req = f.required ? ' aria-required' : '';
  switch (controlOf(f)) {
    case 'textarea': case 'json': case 'list':
      return `<textarea {...a11y}${req} ${text} />`;
    case 'integer': return `<input {...a11y}${req} type="number" step={1} value={${v} ?? ''} ${set("ev.target.value === '' ? null : ev.target.valueAsNumber")} />`;
    case 'number': return `<input {...a11y}${req} type="number" step="any" value={${v} ?? ''} ${set("ev.target.value === '' ? null : ev.target.valueAsNumber")} />`;
    case 'decimal': return `<input {...a11y}${req} type="text" inputMode="decimal" ${text} />`;
    case 'checkbox': return `<input {...a11y} type="checkbox" checked={${v} === true} ${set('ev.target.checked')} />`;
    case 'date': return `<input {...a11y}${req} type="date" ${text} />`;
    case 'time': return `<input {...a11y}${req} type="time" step={1} ${text} />`;
    case 'datetime': return `<input {...a11y}${req} type="datetime-local" step={1} ${text} />`;
    case 'enum': return `<select {...a11y}${req} value={${v} ?? ''} ${set(`ev.target.value === '' ? null : (ev.target.value as ${f.enumName})`)}><option value="">${f.required ? 'Select…' : '—'}</option>{${enumConst(f.enumName!)}.map(x => <option key={x} value={x}>{x}</option>)}</select>`;
    case 'enum-list': return `<select {...a11y} multiple value={[...${v}]} ${set(`[...ev.target.selectedOptions].map(o => o.value as ${f.enumName})`)}>{${enumConst(f.enumName!)}.map(x => <option key={x} value={x}>{x}</option>)}</select>`;
    case 'file': case 'image': {
      const accept = controlOf(f) === 'image' ? ' accept="image/png,image/jpeg,image/gif,image/webp"' : '';
      const setFile = controlOf(f) === 'image'
        ? `void readBase64(ev.target.files?.[0]).then(r => { onChange(${q(n)}, r?.data ?? null); onChange(${q(n + 'ContentType')}, r?.type ?? null); })`
        : `void readBase64(ev.target.files?.[0]).then(r => onChange(${q(n)}, r?.data ?? null))`;
      return `<input {...a11y}${req} type="file"${accept} onChange={ev => ${setFile}} />`;
    }
    default: return `<input {...a11y}${req} type="text"${f.maxLength !== undefined ? ` maxLength={${f.maxLength}}` : ''} ${text} />`;
  }
}

function relationControl(r: RelationModel): string {
  const p = r.dtoProperty!;
  const options = `${r.name}Options.map(o => <option key={o.id} value={o.id}>{o.label}</option>)`;
  return isMany(r)
    ? `<select {...a11y} multiple value={[...value.${p}]} onChange={ev => onChange(${q(p)}, [...ev.target.selectedOptions].map(o => o.value))}>{${options}}</select>`
    : `<select {...a11y}${r.required ? ' aria-required' : ''} value={value.${p} ?? ''} onChange={ev => onChange(${q(p)}, ev.target.value === '' ? null : ev.target.value)}><option value="">${r.required ? 'Select…' : '—'}</option>{${options}}</select>`;
}

export function formTsx(e: EntityModel, m: ProjectModel): string {
  const c = C(e);
  const k = e.kebab;
  const refs = references(e);
  const files = editable(e).some(f => ['file', 'image'].includes(controlOf(f)));
  const enums = enumsOf(e);
  const wide = (f: FieldModel) => ['textarea', 'json', 'list', 'file', 'image', 'enum-list'].includes(controlOf(f));
  const hint = (f: FieldModel) => {
    switch (controlOf(f)) {
      case 'json': return 'JSON';
      case 'list': return 'One value per line';
      case 'datetime': return 'Your local time';
      case 'enum-list': return 'Hold Ctrl or Cmd to pick several';
      default: return f.kind === 'duration' ? 'ISO-8601, e.g. P1DT2H' : undefined;
    }
  };
  return file(lines(
    header(k, [
      `import { Field } from '${SRC_FROM_COMPONENT}shared/ui/field.generated';`,
      files ? `import { readBase64 } from '${SRC_FROM_COMPONENT}shared/base/format.generated';` : undefined,
      `import { ${[`type ${e.name}FormValue`, ...enums.map(n => `type ${n}`)].join(', ')} } from '${ENTITY_FROM_COMPONENT}models/${k}.model.generated';`,
      enums.length ? `import { ${enums.map(enumConst).join(', ')} } from '${contractsModule(m)}';` : undefined,
      `import { ${c}_FIELD_LABELS } from '${ENTITY_FROM_COMPONENT}constants/${k}.constants.generated';`,
    ]),
    '',
    '/** An option of a reference select: the target id and a readable label. */',
    'export interface ReferenceOption {',
    '  readonly id: string;',
    '  readonly label: string;',
    '}',
    '',
    `export interface ${e.name}FormProps {`,
    `  readonly value: ${e.name}FormValue;`,
    policed(e) ? '  /** Field policies: fields not shown at all, and fields shown but not editable. */\n  readonly hidden?: readonly string[];\n  readonly readOnly?: readonly string[];' : undefined,
    '  /** Messages to show, per field (only for fields the user touched, or after Save). */',
    `  readonly errors: Partial<Record<keyof ${e.name}FormValue, string>>;`,
    `  readonly onChange: <K extends keyof ${e.name}FormValue>(field: K, value: ${e.name}FormValue[K]) => void;`,
    ...refs.map(r => `  readonly ${r.name}Options: readonly ReferenceOption[];`),
    '}',
    '',
    `export function ${e.name}Form({ value, errors, onChange${policed(e) ? ', hidden = [], readOnly = []' : ''}${refs.map(r => `, ${r.name}Options`).join('')} }: ${e.name}FormProps) {`,
    '  return (',
    '    <div className="sf-form">',
    ...editable(e).map(f => {
      const h = hint(f);
      const field = `<Field id="${k}-${f.name}" label={${c}_FIELD_LABELS.${f.name}} error={errors.${f.name}${f.kind === 'imageBlob' ? ` ?? errors.${f.name}ContentType` : ''}}${h ? ` hint=${JSON.stringify(h)}` : ''}${wide(f) ? ' wide' : ''}${controlOf(f) === 'checkbox' ? ' check' : ''}>{a11y => ${control(e, f)}}</Field>`;
      // A field policy hides the field, or shows it disabled (a disabled fieldset disables every control inside).
      return f.access
        ? `      {!hidden.includes(${q(f.name)}) && <fieldset className="sf-contents" disabled={readOnly.includes(${q(f.name)})}>${field}</fieldset>}`
        : `      ${field}`;
    }),
    ...refs.map(r => `      <Field id="${k}-${r.dtoProperty}" label={${c}_FIELD_LABELS.${r.dtoProperty}} error={errors.${r.dtoProperty}}${isMany(r) ? ' wide hint="Hold Ctrl or Cmd to pick several"' : ''}>{a11y => ${relationControl(r)}}</Field>`),
    '    </div>',
    '  );',
    '}',
  ));
}

export function formPageTsx(e: EntityModel, m: ProjectModel): string {
  const c = C(e);
  const k = e.kebab;
  const refs = references(e);
  const writes = canCreate(e) || canUpdate(e);
  const targets = [...new Set(refs.map(r => r.target))].sort();
  const optionLabel = (r: RelationModel) => (r.displayField && r.displayField !== 'id' ? `String(x.${r.displayField} ?? x.id)` : 'x.id');
  const wrap = (x: string) => (policed(e) ? `allowed(${x})` : x);
  const body = (kind: 'create' | 'update') => kind === 'create'
    ? wrap(`${e.camel}Extensions.beforeCreate?.(toCreate${e.name}(value)) ?? toCreate${e.name}(value)`)
    : wrap(`${e.camel}Extensions.beforeUpdate?.(toUpdate${e.name}(value${e.versionField ? ', version' : ''})) ?? toUpdate${e.name}(value${e.versionField ? ', version' : ''})`);
  if (!writes) {
    return file(lines(
      header(k, [
        `import { Link } from '${SRC_FROM_COMPONENT}core/navigation/router.generated';`,
        `import { ${c}_LABEL, ${c}_ROUTE } from '${ENTITY_FROM_COMPONENT}constants/${k}.constants.generated';`,
      ]),
      '',
      `/** ${e.name} is read-only through the API: there is nothing to edit. */`,
      `export function ${e.name}FormPage() {`,
      '  return (',
      '    <main className="sf-page">',
      `      <h1>{${c}_LABEL}</h1>`,
      `      <p role="alert">{${c}_LABEL} is read-only.</p>`,
      `      <Link className="sf-button" to={${c}_ROUTE}>Back</Link>`,
      '    </main>',
      '  );',
      '}',
    ));
  }
  return file(lines(
    header(k, [
      "import { type FormEvent, useEffect, useState } from 'react';",
      policed(e) ? `import { useFieldAccess } from '${SRC_FROM_COMPONENT}core/auth/can.generated';` : undefined,
      `import { Link, useNavigate, useParams } from '${SRC_FROM_COMPONENT}core/navigation/router.generated';`,
      `import { problemMessage } from '${contractsModule(m)}';`,
      `import { useTitle } from '${SRC_FROM_COMPONENT}shared/base/use-title.generated';`,
      `import { ${[`empty${e.name}FormValue`, `to${e.name}FormValue`, ...(canCreate(e) ? [`toCreate${e.name}`] : []), ...(canUpdate(e) ? [`toUpdate${e.name}`] : [])].join(', ')} } from '${ENTITY_FROM_COMPONENT}mappers/${k}.mapper.generated';`,
      `import { type ${e.name}FormValue } from '${ENTITY_FROM_COMPONENT}models/${k}.model.generated';`,
      `import { ${c}_LABEL, ${c}_ROUTE } from '${ENTITY_FROM_COMPONENT}constants/${k}.constants.generated';`,
      `import { validate${e.name} } from '${ENTITY_FROM_COMPONENT}validators/${k}.schema.generated';`,
      `import { ${api(e)} } from '${ENTITY_FROM_COMPONENT}services/${k}.api.generated';`,
      ...targets.filter(t => t !== e.name).map(t => {
        const r = refs.find(x => x.target === t)!;
        return `import { ${targetCamel(r)}Api } from '${SIBLING_FROM_COMPONENT}${targetKebab(r)}/services/${targetKebab(r)}.api.generated';`;
      }),
      `import { ${e.camel}Extensions } from '${ENTITY_FROM_COMPONENT}custom/${k}-extensions';`,
      `import { ${e.name}Form${refs.length ? ', type ReferenceOption' : ''} } from '../form/${k}-form.generated';`,
    ]),
    '',
    `export function ${e.name}FormPage() {`,
    '  const { id } = useParams();',
    '  const navigate = useNavigate();',
    `  useTitle((id ? 'Edit ' : 'New ') + ${c}_LABEL.toLowerCase());`,
    `  const [value, setValue] = useState<${e.name}FormValue>(empty${e.name}FormValue);`,
    `  const [touched, setTouched] = useState<ReadonlySet<keyof ${e.name}FormValue>>(new Set());`,
    '  const [submitted, setSubmitted] = useState(false);',
    e.versionField ? '  const [version, setVersion] = useState(0);' : undefined,
    ...refs.map(r => `  const [${r.name}Options, set${r.name.charAt(0).toUpperCase() + r.name.slice(1)}Options] = useState<readonly ReferenceOption[]>([]);`),
    '  const [loading, setLoading] = useState(true);',
    '  const [saving, setSaving] = useState(false);',
    '  const [error, setError] = useState<string | null>(null);',
    '',
    '  useEffect(() => {',
    '    const controller = new AbortController();',
    '    const { signal } = controller;',
    '    (async () => {',
    ...refs.map(r => `      const ${r.name} = await ${targetCamel(r)}Api.list({ page: 0, size: 100 }, { signal });\n      set${r.name.charAt(0).toUpperCase() + r.name.slice(1)}Options(${r.name}.items.map(x => ({ id: x.id, label: ${optionLabel(r)} })));`),
    '      if (id) {',
    `        const item = await ${api(e)}.get(id, { signal });`,
    e.versionField ? `        setVersion(item.${e.versionField});` : undefined,
    `        setValue(to${e.name}FormValue(item));`,
    '      }',
    '    })()',
    '      .catch((err: unknown) => { if (!signal.aborted) setError(problemMessage(err)); })',
    '      .finally(() => { if (!signal.aborted) setLoading(false); });',
    '    return () => controller.abort();',
    '  }, [id]);',
    '',
    policed(e)
      ? `  // Field policies: hidden and read-only fields are neither validated nor sent (the API would ignore them).\n  const access = useFieldAccess(${q(e.kebab)});\n  const skipped = new Set<string>([...access.hidden, ...access.readOnly]);\n  const errors = Object.fromEntries(Object.entries(validate${e.name}(value)).filter(([field]) => !skipped.has(field)));\n  const allowed = <T extends object>(body: T): T => Object.fromEntries(Object.entries(body).filter(([field]) => !skipped.has(field))) as T;`
      : `  const errors = validate${e.name}(value);`,
    `  const shown = Object.fromEntries(Object.entries(errors).filter(([field]) => submitted || touched.has(field as keyof ${e.name}FormValue)));`,
    `  const change = <K extends keyof ${e.name}FormValue>(field: K, next: ${e.name}FormValue[K]) => {`,
    '    setValue(v => ({ ...v, [field]: next }));',
    '    setTouched(t => new Set(t).add(field));',
    '  };',
    '',
    '  const save = async (event: FormEvent<HTMLFormElement>) => {',
    '    event.preventDefault();',
    '    setSubmitted(true);',
    '    if (Object.keys(errors).length > 0 || saving) return;',
    '    setSaving(true);',
    '    setError(null);',
    '    try {',
    canCreate(e) && canUpdate(e)
      ? `      const saved = id ? await ${api(e)}.update(id, ${body('update')}) : await ${api(e)}.create(${body('create')});`
      : canCreate(e)
        ? `      if (id) throw new Error('${e.name} cannot be updated');\n      const saved = await ${api(e)}.create(${body('create')});`
        : `      if (!id) throw new Error('${e.name} cannot be created');\n      const saved = await ${api(e)}.update(id, ${body('update')});`,
    `      navigate(${c}_ROUTE + '/' + encodeURIComponent(saved.id), { replace: true });`,
    '    } catch (err) {',
    '      setError(problemMessage(err));',
    '    } finally {',
    '      setSaving(false);',
    '    }',
    '  };',
    '',
    '  return (',
    '    <main className="sf-page">',
    `      <div className="sf-actions"><Link className="sf-button" to={id ? ${c}_ROUTE + '/' + encodeURIComponent(id) : ${c}_ROUTE}>Cancel</Link></div>`,
    `      <h1>{id ? 'Edit' : 'New'} {${c}_LABEL.toLowerCase()}</h1>`,
    '      {loading && <div className="sf-loading" role="progressbar" aria-label="Loading" />}',
    '      <form onSubmit={event => void save(event)} noValidate>',
    `        <${e.name}Form value={value} errors={shown} onChange={change}${policed(e) ? ' hidden={access.hidden} readOnly={access.readOnly}' : ''}${refs.map(r => ` ${r.name}Options={${r.name}Options}`).join('')} />`,
    '        {error && <p className="sf-error" role="alert">{error}</p>}',
    '        <div className="sf-actions">',
    '          <button className="sf-button primary" type="submit" disabled={saving || loading}>Save</button>',
    '        </div>',
    '      </form>',
    '    </main>',
    '  );',
    '}',
  ));
}

