import { GENERATED_TS, file } from '../shared/code.js';

/** apps/api/src/common/records/table-writers.generated.ts */
export function tableWriters(): string {
  return file(`${GENERATED_TS}
// Tables as streams (ADR 0069): CSV, NDJSON and XLSX, written row by row, so an export never sits in memory as a whole.
import { crc32, createDeflateRaw } from 'node:zlib';
import { Readable } from 'node:stream';

export type TableFormat = 'csv' | 'ndjson' | 'xlsx';
/** number: a number without loss in JavaScript. text: everything else, decimals and dates included. */
export type CellKind = 'text' | 'number' | 'boolean';
export interface TableColumn { readonly name: string; readonly kind: CellKind }
/** One row, in column order. Lists and objects are allowed: CSV and XLSX show them as text. */
export type TableRow = readonly unknown[];

export const TABLE_MEDIA_TYPES: Readonly<Record<TableFormat, string>> = {
  csv: 'text/csv; charset=utf-8',
  ndjson: 'application/x-ndjson',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

/** The table in \`format\`, as chunks. */
export function writeTable(format: TableFormat, columns: readonly TableColumn[], rows: AsyncIterable<TableRow>): AsyncIterable<Buffer> {
  if (format === 'csv') return csv(columns, rows);
  if (format === 'ndjson') return ndjson(columns, rows);
  return xlsx(columns, rows);
}

/** A cell as text: lists of plain values joined with ';', other structures as JSON. */
function asText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value) && value.every(v => typeof v !== 'object')) return value.join(';');
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

const PLAIN_NUMBER = /^[+-]?\\d+(\\.\\d+)?$/;

/**
 * A CSV cell. A spreadsheet runs text that starts with = + - @ as a formula, so such text gets a leading apostrophe,
 * the usual defence against formula injection; plain numbers stay as they are.
 */
export function csvCell(value: unknown): string {
  const text = asText(value);
  const safe = /^[=+\\-@\\t\\r]/.test(text) && !PLAIN_NUMBER.test(text) ? \`'\${text}\` : text;
  return /[",;\\r\\n]/.test(safe) ? \`"\${safe.replace(/"/g, '""')}"\` : safe;
}

async function* csv(columns: readonly TableColumn[], rows: AsyncIterable<TableRow>): AsyncIterable<Buffer> {
  // The byte order mark tells spreadsheets that the file is UTF-8.
  yield Buffer.from('\\uFEFF' + columns.map(c => csvCell(c.name)).join(',') + '\\r\\n');
  for await (const row of rows) yield Buffer.from(row.map(csvCell).join(',') + '\\r\\n');
}

async function* ndjson(columns: readonly TableColumn[], rows: AsyncIterable<TableRow>): AsyncIterable<Buffer> {
  for await (const row of rows) yield Buffer.from(JSON.stringify(Object.fromEntries(columns.map((c, i) => [c.name, row[i] ?? null]))) + '\\n');
}

/** The longest text a cell of a spreadsheet may hold. */
const MAX_CELL = 32_767;
const TRUNCATED = '… (cut, see the CSV)';

const xml = (text: string): string => text
  // Characters XML 1.0 has no way to write, and halves of surrogate pairs.
  // eslint-disable-next-line no-control-regex
  .replace(/[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\uFFFE\\uFFFF]|[\\uD800-\\uDBFF](?![\\uDC00-\\uDFFF])|(?<![\\uD800-\\uDBFF])[\\uDC00-\\uDFFF]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function xlsxCell(value: unknown, kind: CellKind): string {
  if (value === null || value === undefined) return '<c/>';
  if (kind === 'number' && typeof value === 'number' && Number.isFinite(value)) return \`<c><v>\${value}</v></c>\`;
  if (kind === 'boolean' && typeof value === 'boolean') return \`<c t="b"><v>\${value ? 1 : 0}</v></c>\`;
  // Inline text is never read as a formula.
  const text = asText(value);
  return \`<c t="inlineStr"><is><t xml:space="preserve">\${xml(text.length > MAX_CELL ? text.slice(0, MAX_CELL - TRUNCATED.length) + TRUNCATED : text)}</t></is></c>\`;
}

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\\n';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';
const DOCUMENT = 'http://schemas.openxmlformats.org/officeDocument/2006';
const SHEET = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';

async function* xlsx(columns: readonly TableColumn[], rows: AsyncIterable<TableRow>): AsyncIterable<Buffer> {
  async function* sheet(): AsyncIterable<Buffer> {
    yield Buffer.from(\`\${XML}<worksheet xmlns="\${SHEET}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetData>\`
      + \`<row>\${columns.map(c => xlsxCell(c.name, 'text')).join('')}</row>\`);
    for await (const row of rows) yield Buffer.from(\`<row>\${columns.map((c, i) => xlsxCell(row[i], c.kind)).join('')}</row>\`);
    yield Buffer.from('</sheetData></worksheet>');
  }
  const part = (body: string) => async function* (): AsyncIterable<Buffer> { yield Buffer.from(XML + body); };
  yield* zip([
    ['[Content_Types].xml', part(\`<Types xmlns="\${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>\`)],
    ['_rels/.rels', part(\`<Relationships xmlns="\${PACKAGE}/relationships"><Relationship Id="rId1" Type="\${DOCUMENT}/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>\`)],
    ['xl/workbook.xml', part(\`<workbook xmlns="\${SHEET}" xmlns:r="\${DOCUMENT}/relationships"><sheets><sheet name="Export" sheetId="1" r:id="rId1"/></sheets></workbook>\`)],
    ['xl/_rels/workbook.xml.rels', part(\`<Relationships xmlns="\${PACKAGE}/relationships"><Relationship Id="rId1" Type="\${DOCUMENT}/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>\`)],
    ['xl/worksheets/sheet1.xml', sheet],
  ]);
}

/** A ZIP archive with sizes after each entry (data descriptors), so nothing has to be known before it is written. */
async function* zip(entries: readonly (readonly [string, () => AsyncIterable<Buffer>])[]): AsyncIterable<Buffer> {
  // 1 January 1980, the first day a ZIP can name: the same data gives the same file.
  const TIME = 0; const DATE = 0x21; const VERSION = 20; const DEFLATE = 8; const FLAGS = 0x0808; // descriptor, UTF-8 names
  const central: Buffer[] = [];
  let offset = 0;
  for (const [path, content] of entries) {
    const name = Buffer.from(path);
    const start = offset;
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0); header.writeUInt16LE(VERSION, 4); header.writeUInt16LE(FLAGS, 6); header.writeUInt16LE(DEFLATE, 8);
    header.writeUInt16LE(TIME, 10); header.writeUInt16LE(DATE, 12); header.writeUInt16LE(name.length, 26);
    yield Buffer.concat([header, name]);
    let crc = 0; let size = 0; let packed = 0;
    async function* measured(): AsyncIterable<Buffer> {
      for await (const chunk of content()) { crc = crc32(chunk, crc); size += chunk.length; yield chunk; }
    }
    const source = Readable.from(measured(), { objectMode: false });
    const deflate = createDeflateRaw();
    source.on('error', err => deflate.destroy(err));
    source.pipe(deflate);
    try {
      for await (const chunk of deflate as AsyncIterable<Buffer>) { packed += chunk.length; yield chunk; }
    } finally {
      source.destroy();
      deflate.destroy();
    }
    if (size > 0xffffffff || packed > 0xffffffff) throw new Error('The export is too large for one XLSX file.');
    const descriptor = Buffer.alloc(16);
    descriptor.writeUInt32LE(0x08074b50, 0); descriptor.writeUInt32LE(crc, 4); descriptor.writeUInt32LE(packed, 8); descriptor.writeUInt32LE(size, 12);
    yield descriptor;
    offset = start + header.length + name.length + packed + descriptor.length;
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(VERSION, 4); entry.writeUInt16LE(VERSION, 6); entry.writeUInt16LE(FLAGS, 8);
    entry.writeUInt16LE(DEFLATE, 10); entry.writeUInt16LE(TIME, 12); entry.writeUInt16LE(DATE, 14); entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(packed, 20); entry.writeUInt32LE(size, 24); entry.writeUInt16LE(name.length, 28); entry.writeUInt32LE(start, 42);
    central.push(entry, name);
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(offset, 16);
  yield Buffer.concat([directory, end]);
}
`);
}
