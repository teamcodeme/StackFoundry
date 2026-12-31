import { GENERATED_TS, file } from '../shared/code.js';

/** Intervals of a trend; the contract, the SDK and the runtime name the same ones. */
export const TREND_INTERVALS = ['day', 'week', 'month', 'quarter', 'year'] as const;

/** apps/api/src/common/records/reports.generated.ts */
export function reports(): string {
  return file(`${GENERATED_TS}
// Trends and pivot tables (ADR 0070). The database groups the rows a list with the same filters returns; this file
// checks the parameters against the whitelist, writes the select and gives the result its shape.
import { BadRequestException } from '@nestjs/common';
import type { ObjectLiteral, SelectQueryBuilder } from 'typeorm';
import {
  applyFilters, chooseField, groupKey, groupKeySql, measuredValue, measureSql, parseGroup, parseListQuery, parseMeasure, takeParameters,
  type ChosenField, type ListQuery, type ListSpec, type Measure,
} from '../query/list-query.generated.js';

/** The most points a trend and the most cells a pivot may have; a larger one is refused, never cut off. */
export const MAX_TREND_POINTS = 1000;
export const MAX_PIVOT_CELLS = 5000;

const INTERVALS = [${TREND_INTERVALS.map(i => `'${i}'`).join(', ')}] as const;
export type TrendInterval = (typeof INTERVALS)[number];

export interface TrendQuery extends Measure {
  readonly date: ChosenField;
  readonly interval: TrendInterval;
  /** Where a day begins, for moments in time; null for plain dates, which have no time zone. */
  readonly timeZone: string | null;
  readonly where: ListQuery['where'];
}

export interface Trend {
  readonly date: string;
  readonly interval: TrendInterval;
  readonly timeZone: string | null;
  readonly fn: string;
  readonly field: string | null;
  /** From the first period with records to the last, without gaps. \`start\`: first day of the period. */
  readonly points: readonly { readonly start: string; readonly value: number | string | null }[];
}

export interface PivotQuery extends Measure {
  readonly row: ChosenField;
  readonly column: ChosenField;
  readonly where: ListQuery['where'];
}

export interface Pivot {
  readonly row: string;
  readonly column: string;
  readonly fn: string;
  readonly field: string | null;
  readonly columns: readonly { readonly key: unknown; readonly total: number | string | null }[];
  /** \`values\` has one value per column, in the order of \`columns\`. */
  readonly rows: readonly { readonly key: unknown; readonly values: readonly (number | string | null)[]; readonly total: number | string | null }[];
  readonly total: number | string | null;
}

function timeZoneOf(name: string): string {
  // Names only: PostgreSQL reads the sign of a bare offset such as +05:30 the other way round.
  if (/^[A-Za-z][A-Za-z0-9_+/-]{1,63}$/.test(name)) {
    try {
      return new Intl.DateTimeFormat('en', { timeZone: name }).resolvedOptions().timeZone;
    } catch { /* unknown */ }
  }
  throw new BadRequestException("Parameter 'timeZone' must be a time zone name such as Asia/Colombo.");
}

export function parseTrendQuery(raw: Readonly<Record<string, unknown>>, spec: ListSpec, hidden: readonly string[]): TrendQuery {
  const { own, filters } = takeParameters(raw, ['date', 'interval', 'timeZone', 'fn', 'field'], 'trends');
  const date = chooseField(own.date, ['date', 'instant'], spec, hidden);
  if (!date) throw new BadRequestException("Parameter 'date' must be a date field.");
  const interval = (own.interval ?? 'day') as TrendInterval;
  if (!INTERVALS.includes(interval)) throw new BadRequestException(\`Parameter 'interval' must be one of \${INTERVALS.join(', ')}.\`);
  if (date.kind === 'date' && own.timeZone !== undefined) throw new BadRequestException(\`'\${date.name}' is a plain date, so it has no time zone.\`);
  return {
    ...parseMeasure(own.fn, own.field, spec, hidden), date, interval,
    timeZone: date.kind === 'date' ? null : timeZoneOf(own.timeZone ?? 'UTC'),
    where: parseListQuery(filters, spec, hidden).where,
  };
}

/** Adds the trend select to a query that already has its scope (owner rows, drafts). Values are bound. */
export function applyTrend<T extends ObjectLiteral>(qb: SelectQueryBuilder<T>, alias: string, query: TrendQuery): SelectQueryBuilder<T> {
  applyFilters(qb, alias, query.where);
  const column = \`\${alias}.\${query.date.column}\`;
  const local = query.timeZone === null ? \`CAST(\${column} AS timestamp)\` : \`(\${column} AT TIME ZONE :timeZone)\`;
  if (query.timeZone !== null) qb.setParameter('timeZone', query.timeZone);
  // GROUP BY 1: the first selected value. Repeating the expression would bind the time zone twice, as two expressions.
  return qb.select(\`TO_CHAR(DATE_TRUNC('\${query.interval}', \${local}), 'YYYY-MM-DD')\`, 'start').addSelect(measureSql(alias, query), 'value')
    .andWhere(\`\${column} IS NOT NULL\`).groupBy('1').orderBy('start', 'ASC').limit(MAX_TREND_POINTS + 1);
}

/** The first day of the period after the one that starts on \`start\`. */
export function nextPeriod(start: string, interval: TrendInterval): string {
  const day = new Date(\`\${start}T00:00:00Z\`);
  if (interval === 'day' || interval === 'week') day.setUTCDate(day.getUTCDate() + (interval === 'day' ? 1 : 7));
  else day.setUTCMonth(day.getUTCMonth() + { month: 1, quarter: 3, year: 12 }[interval]);
  return day.toISOString().slice(0, 10);
}

/** The points in order, with the periods that have no records in between. */
export function trendOf(query: TrendQuery, rows: readonly { start: string; value: unknown }[]): Trend {
  const tooLong = () => new BadRequestException(\`The trend has more than \${MAX_TREND_POINTS} periods. Add filters or choose a longer interval.\`);
  if (rows.length > MAX_TREND_POINTS || rows.some(row => !/^\\d{4}-\\d{2}-\\d{2}$/.test(row.start))) throw tooLong();
  const points: { start: string; value: number | string | null }[] = [];
  for (const row of rows) {
    for (let start = points.length ? nextPeriod(points.at(-1)!.start, query.interval) : row.start; start < row.start; start = nextPeriod(start, query.interval)) {
      points.push({ start, value: query.fn === 'count' ? 0 : null });
      if (points.length >= MAX_TREND_POINTS) throw tooLong();
    }
    points.push({ start: row.start, value: measuredValue(query, row.value) });
  }
  return { date: query.date.name, interval: query.interval, timeZone: query.timeZone, fn: query.fn, field: query.field?.name ?? null, points };
}

export function parsePivotQuery(raw: Readonly<Record<string, unknown>>, spec: ListSpec, hidden: readonly string[]): PivotQuery {
  const { own, filters } = takeParameters(raw, ['row', 'column', 'fn', 'field'], 'pivot tables');
  const row = parseGroup(own.row, spec, hidden);
  const column = parseGroup(own.column, spec, hidden);
  if (row.name === column.name) throw new BadRequestException("Parameters 'row' and 'column' must be different fields.");
  return { ...parseMeasure(own.fn, own.field, spec, hidden), row, column, where: parseListQuery(filters, spec, hidden).where };
}

/** One row per cell, per row total, per column total and for the grand total. \`level\` says which (bits: row, column). */
export interface PivotCell { readonly level: number; readonly rowKey: unknown; readonly columnKey: unknown; readonly value: unknown }

/** CUBE lets the database compute the totals too: an average of averages would be wrong. */
export function applyPivot<T extends ObjectLiteral>(qb: SelectQueryBuilder<T>, alias: string, query: PivotQuery): SelectQueryBuilder<T> {
  applyFilters(qb, alias, query.where);
  const [row, column] = [\`\${alias}.\${query.row.column}\`, \`\${alias}.\${query.column.column}\`];
  return qb.select(\`GROUPING(\${row}, \${column})\`, 'level').addSelect(groupKeySql(alias, query.row), 'rowKey').addSelect(groupKeySql(alias, query.column), 'columnKey')
    .addSelect(measureSql(alias, query), 'value').groupBy(\`CUBE (\${row}, \${column})\`)
    .orderBy(row, 'ASC', 'NULLS LAST').addOrderBy(column, 'ASC', 'NULLS LAST').limit(MAX_PIVOT_CELLS + 1);
}

export function pivotOf(query: PivotQuery, cells: readonly PivotCell[]): Pivot {
  if (cells.length > MAX_PIVOT_CELLS) throw new BadRequestException(\`The pivot table has more than \${MAX_PIVOT_CELLS} cells. Add filters or choose fields with fewer values.\`);
  const value = (cell: PivotCell) => measuredValue(query, cell.value);
  const at = (level: number) => cells.filter(cell => Number(cell.level) === level);
  const none = query.fn === 'count' ? 0 : null;
  const columns = at(2).map(cell => ({ key: groupKey(query.column, cell.columnKey), total: value(cell) }));
  const place = new Map(columns.map((column, i) => [column.key, i]));
  const rows = at(1).map(cell => ({ key: groupKey(query.row, cell.rowKey), values: columns.map((): number | string | null => none), total: value(cell) }));
  const line = new Map(rows.map(row => [row.key, row]));
  for (const cell of at(0)) line.get(groupKey(query.row, cell.rowKey))!.values[place.get(groupKey(query.column, cell.columnKey))!] = value(cell);
  const total = at(3)[0];
  return { row: query.row.name, column: query.column.name, fn: query.fn, field: query.field?.name ?? null, columns, rows, total: total ? value(total) : none };
}
`);
}

/** apps/api/src/common/records/reports.generated.spec.ts: parameters and shapes, without a database. */
export function reportsSpec(): string {
  return file(`${GENERATED_TS}
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BadRequestException } from '@nestjs/common';
import type { ListSpec } from '../query/list-query.generated.js';
import { MAX_PIVOT_CELLS, MAX_TREND_POINTS, nextPeriod, parsePivotQuery, parseTrendQuery, pivotOf, trendOf } from './reports.generated.js';

const SPEC: ListSpec = {
  alias: 'sale', sortable: { id: 'id' }, defaultSort: 'id', maxPageSize: 100,
  filters: {
    at: { column: 'at', kind: 'instant', ops: ['gte'] },
    day: { column: 'day', kind: 'date', ops: ['equals'] },
    shop: { column: 'shop', kind: 'string', ops: ['equals'] },
    size: { column: 'size', kind: 'integer', ops: ['equals'] },
    price: { column: 'price', kind: 'decimal', ops: ['gt'] },
  },
};

describe('trends', () => {
  it('steps through the calendar', () => {
    assert.equal(nextPeriod('2028-02-28', 'day'), '2028-02-29');
    assert.equal(nextPeriod('2026-12-28', 'week'), '2027-01-04');
    assert.equal(nextPeriod('2026-12-01', 'month'), '2027-01-01');
    assert.equal(nextPeriod('2026-10-01', 'quarter'), '2027-01-01');
    assert.equal(nextPeriod('2026-01-01', 'year'), '2027-01-01');
  });

  it('fills the periods without records', () => {
    const rows = [{ start: '2026-01-01', value: '2' }, { start: '2026-04-01', value: '1' }];
    assert.deepEqual(trendOf(parseTrendQuery({ date: 'at', interval: 'month' }, SPEC, []), rows).points.map(p => p.value), [2, 0, 0, 1]);
    const sum = trendOf(parseTrendQuery({ date: 'at', interval: 'month', fn: 'sum', field: 'price' }, SPEC, []), rows);
    assert.deepEqual(sum.points, [{ start: '2026-01-01', value: '2' }, { start: '2026-02-01', value: null }, { start: '2026-03-01', value: null }, { start: '2026-04-01', value: '1' }]);
    assert.deepEqual(trendOf(parseTrendQuery({ date: 'day' }, SPEC, []), []).points, []);
  });

  it('refuses a trend with too many periods', () => {
    const query = parseTrendQuery({ date: 'at' }, SPEC, []);
    assert.throws(() => trendOf(query, [{ start: '1900-01-01', value: 1 }, { start: '2026-01-01', value: 1 }]), BadRequestException);
    assert.throws(() => trendOf(query, Array.from({ length: MAX_TREND_POINTS + 1 }, () => ({ start: '2026-01-01', value: 1 }))), BadRequestException);
    assert.throws(() => trendOf(query, [{ start: '12026-01-01', value: 1 }]), BadRequestException);
  });

  it('checks its parameters', () => {
    assert.equal(parseTrendQuery({ date: 'at' }, SPEC, []).timeZone, 'UTC');
    assert.equal(parseTrendQuery({ date: 'day' }, SPEC, []).timeZone, null);
    assert.equal(parseTrendQuery({ date: 'at', timeZone: 'Asia/Tokyo' }, SPEC, []).timeZone, 'Asia/Tokyo');
    for (const bad of [
      {}, { date: 'shop' }, { date: 'constructor' }, { date: 'at', interval: 'hour' }, { date: 'at', timeZone: '+05:30' }, { date: 'at', timeZone: 'Mars/Base' },
      { date: 'day', timeZone: 'UTC' }, { date: 'at', fn: 'sum' }, { date: 'at', fn: 'sum', field: 'shop' }, { date: 'at', page: '0' }, { date: 'at', 'nope.equals': '1' }, { date: ['at', 'day'] },
    ]) assert.throws(() => parseTrendQuery(bad, SPEC, []), BadRequestException, JSON.stringify(bad));
    assert.throws(() => parseTrendQuery({ date: 'at' }, SPEC, ['at']), BadRequestException, 'a hidden field');
  });
});

describe('pivot tables', () => {
  it('puts cells and totals in their places, also for empty keys', () => {
    const query = parsePivotQuery({ row: 'shop', column: 'size' }, SPEC, []);
    assert.deepEqual(pivotOf(query, [
      { level: 0, rowKey: 'A', columnKey: '1', value: '2' }, { level: 0, rowKey: 'A', columnKey: null, value: '1' }, { level: 1, rowKey: 'A', columnKey: null, value: '3' },
      { level: 0, rowKey: null, columnKey: '1', value: '4' }, { level: 1, rowKey: null, columnKey: null, value: '4' },
      { level: 2, rowKey: null, columnKey: '1', value: '6' }, { level: 2, rowKey: null, columnKey: null, value: '1' }, { level: 3, rowKey: null, columnKey: null, value: '7' },
    ]), {
      row: 'shop', column: 'size', fn: 'count', field: null,
      columns: [{ key: 1, total: 6 }, { key: null, total: 1 }],
      rows: [{ key: 'A', values: [2, 1], total: 3 }, { key: null, values: [4, 0], total: 4 }],
      total: 7,
    });
  });

  it('refuses a table that would be cut off, and bad parameters', () => {
    const query = parsePivotQuery({ row: 'shop', column: 'size' }, SPEC, []);
    assert.throws(() => pivotOf(query, Array.from({ length: MAX_PIVOT_CELLS + 1 }, () => ({ level: 0, rowKey: 'A', columnKey: '1', value: 1 }))), BadRequestException);
    for (const bad of [{}, { row: 'shop' }, { row: 'shop', column: 'shop' }, { row: 'shop', column: 'at' }, { row: 'shop', column: 'size', fn: 'max' }, { row: 'shop', column: 'size', sort: 'id' }]) {
      assert.throws(() => parsePivotQuery(bad, SPEC, []), BadRequestException, JSON.stringify(bad));
    }
    assert.throws(() => parsePivotQuery({ row: 'shop', column: 'size' }, SPEC, ['size']), BadRequestException, 'a hidden field');
  });
});
`);
}
