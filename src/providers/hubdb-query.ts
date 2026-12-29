// SPDX-License-Identifier: GPL-3.0-or-later
//
// Parses HubL's HubDB query strings and turns them into parameterised SQL
// for the SQLite store. Query syntax (as passed to hubdb_table_rows):
//
//   column=value | column__op=value   filters, combined with AND
//   orderBy=column | orderBy=-column  sorting (repeatable)
//   limit=N, offset=N                 paging
//   geo_distance(col,lat,long,unit)__lt=10  distance filter; also valid in orderBy
//
// Operators: eq ne (or neq) contains icontains startswith like not_like
//            lt lte gt gte is_null not_null in nin
// HubSpot has no "range" or "not_in" operator: those suffixes are read as part
// of the column name, which then doesn't exist (checked on a portal).
//
// Checked on a portal too (cases hubdb_empty_* and hubdb_query_*): an empty
// cell never matches ne, nin or not_like; "like" is a plain case-sensitive
// "contains", with no wildcards; and several filters make HubSpot return no
// rows at all, which are errors here so the author gets a warning.

import { HubDbQueryError, type HubDbColumn, type HubDbColumnType, type HubDbTable } from './types.ts';

export const OPERATORS = [
  'eq', 'ne', 'contains', 'icontains', 'startswith', 'like', 'not_like',
  'lt', 'lte', 'gt', 'gte', 'is_null', 'not_null', 'in', 'not_in',
] as const;
export type Operator = (typeof OPERATORS)[number];

/** The suffixes a query may use, and the operator each means. */
const SUFFIXES: Record<string, Operator> = {
  eq: 'eq', ne: 'ne', neq: 'ne', contains: 'contains', icontains: 'icontains', startswith: 'startswith',
  like: 'like', not_like: 'not_like', lt: 'lt', lte: 'lte', gt: 'gt', gte: 'gte',
  is_null: 'is_null', not_null: 'not_null', in: 'in', nin: 'not_in',
};

/** Suffixes people expect that HubSpot doesn't have, with what to write instead. */
const NOT_OPERATORS: Record<string, string> = {
  not_in: 'HubDB has no "not_in" operator; use "nin"',
  range: 'HubDB has no "range" operator; use "gte" and "lte"',
};

export interface GeoRef { column: string; lat: number; lon: number; unit: string }

export interface QueryFilter { column: string; op: Operator; value: string; geo?: GeoRef }
export interface QueryOrder { column: string; desc: boolean; geo?: GeoRef }

export interface ParsedQuery {
  filters: QueryFilter[];
  orderBy: QueryOrder[];
  limit: number;
  offset: number;
}

export const DEFAULT_LIMIT = 1000;
export const MAX_LIMIT = 10000;

const GEO_RE = /^geo_distance\(\s*([A-Za-z0-9_]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*(?:,\s*([A-Za-z]+)\s*)?\)$/i;

function parseGeo(s: string): GeoRef | undefined {
  const m = GEO_RE.exec(s.trim());
  if (!m) return undefined;
  const lat = Number(m[2]);
  const lon = Number(m[3]);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) throw new HubDbQueryError(`geo_distance needs numeric latitude and longitude, got "${m[2]}" and "${m[3]}"`);
  return { column: m[1], lat, lon, unit: (m[4] ?? 'MI').toUpperCase() };
}

export function parseHubDbQuery(query: string | undefined | null): ParsedQuery {
  const out: ParsedQuery = { filters: [], orderBy: [], limit: DEFAULT_LIMIT, offset: 0 };
  if (!query) return out;
  const bad = /%(?![0-9a-f]{2}).{0,2}/i.exec(String(query));
  if (bad) throw new HubDbQueryError(`"${bad[0]}" isn't a valid URL escape, so HubSpot returns no rows for this query; write a percent sign as "%25" (|urlencode does it)`);
  const params = new URLSearchParams(String(query).trim().replace(/^[?&]+/, ''));
  for (const [rawKey, value] of params) {
    const key = rawKey.trim();
    if (!key) continue;
    const lower = key.toLowerCase();
    if (lower === 'orderby' || lower === 'order_by' || lower === 'sort') {
      for (const part of splitOutsideParens(value)) {
        const p = part.trim();
        if (!p) continue;
        const desc = p.startsWith('-');
        const col = desc ? p.slice(1) : p;
        const geo = parseGeo(col);
        out.orderBy.push({ column: geo ? geo.column : col, desc, geo });
      }
      continue;
    }
    if (lower === 'limit') { out.limit = clampInt(value, DEFAULT_LIMIT, 0, MAX_LIMIT); continue; }
    if (lower === 'offset') { out.offset = clampInt(value, 0, 0, Number.MAX_SAFE_INTEGER); continue; }

    let column = key;
    let op: Operator = 'eq';
    const idx = key.lastIndexOf('__');
    if (idx > 0) {
      const suffix = key.slice(idx + 2).toLowerCase();
      if (Object.hasOwn(SUFFIXES, suffix)) {
        column = key.slice(0, idx);
        op = SUFFIXES[suffix];
      } else if (Object.hasOwn(NOT_OPERATORS, suffix)) {
        throw new HubDbQueryError(`Column "${key}" does not exist: ${NOT_OPERATORS[suffix]}`);
      }
    }
    const geo = parseGeo(column);
    if (geo && !['lt', 'lte', 'gt', 'gte', 'eq', 'ne'].includes(op)) {
      throw new HubDbQueryError(`geo_distance only supports numeric comparisons, not "${op}"`);
    }
    out.filters.push({ column: geo ? geo.column : column, op, value, geo });
  }
  return out;
}

function splitOutsideParens(s: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let cur = '';
  for (const c of s) {
    if (c === '(') depth++;
    if (c === ')') depth--;
    if (c === ',' && depth === 0) { parts.push(cur); cur = ''; continue; }
    cur += c;
  }
  parts.push(cur);
  return parts;
}

function clampInt(v: string, def: number, min: number, max: number): number {
  const n = parseInt(v, 10);
  if (Number.isNaN(n)) return def;
  return Math.min(Math.max(n, min), max);
}

// ---- SQL ------------------------------------------------------------------

export const SYSTEM_COLUMNS: Record<string, HubDbColumnType> = {
  hs_id: 'NUMBER',
  hs_path: 'TEXT',
  hs_name: 'TEXT',
  hs_child_table_id: 'NUMBER',
  hs_created_at: 'DATETIME',
  hs_updated_at: 'DATETIME',
};

export function quoteIdent(name: string): string {
  return '"' + name.replace(/"/g, '""') + '"';
}

/** Name of the SQLite table holding a HubDB table's rows. */
export function rowTableName(tableId: number): string {
  return `hubdb_rows_${tableId}`;
}

const JSON_TYPES = new Set<HubDbColumnType>(['SELECT', 'MULTISELECT', 'IMAGE', 'VIDEO', 'FILE', 'LOCATION', 'FOREIGN_ID', 'HUBSPOT_USER']);
export const isJsonColumn = (t: HubDbColumnType) => JSON_TYPES.has(t);

export function sqliteType(t: HubDbColumnType): string {
  switch (t) {
    case 'NUMBER': case 'CURRENCY': return 'REAL';
    case 'BOOLEAN': case 'DATE': case 'DATETIME': return 'INTEGER';
    default: return 'TEXT';
  }
}

/** HubSpot's date filters only take epoch milliseconds; an ISO date matches nothing there. */
function toDateMs(v: string): number {
  if (/^-?\d+(\.\d+)?$/.test(v)) return Number(v);
  throw new HubDbQueryError(`"${v}" is not a date HubDB can filter by: use milliseconds since 1970, such as {{ "2026-11-01"|strtodate("yyyy-MM-dd")|unixtimestamp }}. HubSpot returns no rows for this query`);
}

function scalar(type: HubDbColumnType, v: string): string | number {
  switch (type) {
    case 'NUMBER': case 'CURRENCY': {
      const n = Number(v);
      if (v.trim() === '' || Number.isNaN(n)) throw new HubDbQueryError(`"${v}" is not a number`);
      return n;
    }
    case 'BOOLEAN': return ['true', '1', 'yes'].includes(v.trim().toLowerCase()) ? 1 : 0;
    case 'DATE': case 'DATETIME': return toDateMs(v);
    default: return v;
  }
}

const list = (v: string) => v.split(',').map((x) => x.trim()).filter((x) => x !== '');

const GEO_UNITS: Record<string, number> = { MI: 1, MILES: 1, KM: 1.609344, KILOMETERS: 1.609344, M: 1609.344, METERS: 1609.344, FT: 5280, FEET: 5280, NM: 0.868976 };

export function geoUnitFactor(unit: string): number {
  const f = GEO_UNITS[unit.toUpperCase()];
  if (!f) throw new HubDbQueryError(`Unknown geo_distance unit "${unit}" (use MI, KM, M, FT or NM)`);
  return f;
}

export interface SqlQuery { sql: string; params: Array<string | number | null> }

/** Whether a foreign table has a row with this id; null when that table isn't in the store. */
export type ForeignRowCheck = (tableId: number, rowId: string) => boolean | null;

/**
 * HubSpot returns no rows when a negative or list filter names an option (or
 * foreign row) that doesn't exist, even if the others in the list do.
 */
function checkValues(c: HubDbColumn | undefined, op: Operator, value: string, foreignRow?: ForeignRowCheck): void {
  if (!c || !['ne', 'in', 'not_in'].includes(op)) return;
  const vals = c.type === 'SELECT' && op === 'ne' ? [value] : list(value);
  const none = 'so HubSpot returns no rows for this query';
  if (c.type === 'SELECT' || c.type === 'MULTISELECT') {
    if (!vals.length) throw new HubDbQueryError(`The filter on "${c.name}" has no value, ${none}`);
    for (const v of vals) {
      if (!(c.options ?? []).some((o) => o.name === v || String(o.id) === v)) throw new HubDbQueryError(`"${v}" isn't an option of column "${c.name}" (they are ${(c.options ?? []).map((o) => o.name).join(', ') || 'none'}), ${none}`);
    }
  }
  if (c.type === 'FOREIGN_ID' && c.foreignTableId !== undefined && foreignRow) {
    for (const v of vals) if (/^\d+$/.test(v) && foreignRow(c.foreignTableId, v) === false) throw new HubDbQueryError(`No row of the table column "${c.name}" points to has the id ${v}, ${none}`);
  }
}

export function buildSql(table: HubDbTable, q: ParsedQuery, foreignRow?: ForeignRowCheck): SqlQuery {
  const cols = new Map<string, HubDbColumn>(table.columns.map((c) => [c.name, c]));
  const typeOf = (name: string): HubDbColumnType => {
    if (Object.hasOwn(SYSTEM_COLUMNS, name)) return SYSTEM_COLUMNS[name];
    const c = cols.get(name);
    if (!c) throw new HubDbQueryError(`Column "${name}" does not exist in table "${table.name}"`);
    return c.type;
  };
  const params: Array<string | number | null> = [];
  const where: string[] = [];

  const geoExpr = (g: GeoRef) => {
    if (typeOf(g.column) !== 'LOCATION') throw new HubDbQueryError(`geo_distance needs a LOCATION column; "${g.column}" is ${typeOf(g.column)}`);
    params.push(g.lat, g.lon, geoUnitFactor(g.unit));
    return `hubdb_geo_distance(${quoteIdent(g.column)}, ?, ?, ?)`;
  };

  for (const f of q.filters) {
    if (f.geo) {
      const expr = geoExpr(f.geo);
      where.push(numericCompare(expr, f.op, f.value, params));
      continue;
    }
    const type = typeOf(f.column);
    // No child table is 0, not an empty cell.
    const col = f.column === 'hs_child_table_id' ? `COALESCE(${quoteIdent(f.column)}, 0)` : quoteIdent(f.column);
    checkValues(cols.get(f.column), f.op, f.value, foreignRow);
    where.push(filterSql(col, type, f.op, f.value, params));
  }

  const order: string[] = [];
  for (const o of q.orderBy) {
    const dir = o.desc ? 'DESC' : 'ASC';
    if (o.geo) { order.push(`${geoExpr(o.geo)} ${dir}`); continue; }
    const type = typeOf(o.column);
    const col = quoteIdent(o.column);
    if (type === 'SELECT') order.push(`json_extract(${col}, '$.name') ${dir}`);
    else if (type === 'TEXT' || type === 'RICHTEXT' || type === 'URL') order.push(`${col} COLLATE NOCASE ${dir}`);
    else order.push(`${col} ${dir}`);
  }
  order.push('hs_order ASC', 'hs_id ASC');

  let sql = `SELECT * FROM ${quoteIdent(rowTableName(table.id))}`;
  if (where.length) sql += ` WHERE ${where.join(' AND ')}`;
  sql += ` ORDER BY ${order.join(', ')} LIMIT ? OFFSET ?`;
  params.push(q.limit, q.offset);
  return { sql, params };
}

function numericCompare(expr: string, op: Operator, value: string, params: Array<string | number | null>): string {
  const n = (v: string) => { const x = Number(v); if (Number.isNaN(x)) throw new HubDbQueryError(`"${v}" is not a number`); return x; };
  switch (op) {
    case 'eq': params.push(n(value)); return `${expr} = ?`;
    case 'ne': params.push(n(value)); return `${expr} != ?`;
    case 'lt': params.push(n(value)); return `${expr} < ?`;
    case 'lte': params.push(n(value)); return `${expr} <= ?`;
    case 'gt': params.push(n(value)); return `${expr} > ?`;
    case 'gte': params.push(n(value)); return `${expr} >= ?`;
  }
  throw new HubDbQueryError(`Operator "${op}" is not valid here`);
}

/** SQL matching one option of a SELECT column (by name, label or id). */
function optionMatch(jsonExpr: string, values: string[], params: Array<string | number | null>): string {
  const ph = values.map(() => '?').join(', ');
  params.push(...values, ...values);
  return `(json_extract(${jsonExpr}, '$.name') IN (${ph}) OR CAST(json_extract(${jsonExpr}, '$.id') AS TEXT) IN (${ph}))`;
}

function filterSql(col: string, type: HubDbColumnType, op: Operator, value: string, params: Array<string | number | null>): string {
  if (op === 'is_null') {
    return type === 'MULTISELECT' || type === 'FOREIGN_ID'
      ? `(${col} IS NULL OR json_array_length(${col}) = 0)`
      : `(${col} IS NULL OR ${col} = '')`;
  }
  if (op === 'not_null') {
    return type === 'MULTISELECT' || type === 'FOREIGN_ID'
      ? `(${col} IS NOT NULL AND json_array_length(${col}) > 0)`
      : `(${col} IS NOT NULL AND ${col} != '')`;
  }

  if (type === 'SELECT') {
    switch (op) {
      case 'eq': return optionMatch(col, [value], params);
      case 'ne': return `(${col} IS NOT NULL AND NOT ${optionMatch(col, [value], params)})`;
      case 'in': return optionMatch(col, list(value), params);
      case 'not_in': return `(${col} IS NOT NULL AND NOT ${optionMatch(col, list(value), params)})`;
    }
    throw new HubDbQueryError(`Operator "${op}" is not supported for SELECT columns`);
  }

  if (type === 'MULTISELECT' || type === 'FOREIGN_ID') {
    const vals = list(value);
    const anyOf = (vs: string[]) => `EXISTS (SELECT 1 FROM json_each(${col}) AS o WHERE ${optionMatch('o.value', vs, params)})`;
    // The cell holds exactly these values, in any order.
    const exactly = () => {
      params.push(vals.length);
      return `(json_array_length(${col}) = ? AND ${'(' + (vals.map((v) => anyOf([v])).join(' AND ') || '1') + ')'})`;
    };
    switch (op) {
      case 'in': return anyOf(vals);
      // The cell's whole value isn't one of these: with "a", a cell holding a and b still matches.
      case 'not_in':
        if (type === 'FOREIGN_ID') throw new HubDbQueryError('HubDB\'s "nin" doesn\'t work on FOREIGN_ID columns; HubSpot returns no rows for it');
        return `(json_array_length(${col}) > 1 OR (json_array_length(${col}) = 1 AND NOT ${anyOf(vals)}))`;
      case 'contains': return '(' + vals.map((v) => anyOf([v])).join(' AND ') + ')';
      case 'eq': return exactly();
      case 'ne': return `(json_array_length(${col}) > 0 AND NOT ${exactly()})`;
    }
    throw new HubDbQueryError(`Operator "${op}" is not supported for ${type} columns`);
  }

  if (isJsonColumn(type)) throw new HubDbQueryError(`Filtering on ${type} columns only supports is_null / not_null`);

  switch (op) {
    case 'eq': params.push(scalar(type, value)); return `${col} = ?`;
    case 'ne': params.push(scalar(type, value)); return `(${col} != '' AND ${col} != ?)`;
    case 'lt': params.push(scalar(type, value)); return `${col} < ?`;
    case 'lte': params.push(scalar(type, value)); return `${col} <= ?`;
    case 'gt': params.push(scalar(type, value)); return `${col} > ?`;
    case 'gte': params.push(scalar(type, value)); return `${col} >= ?`;
    case 'in': case 'not_in': {
      if (type !== 'NUMBER') throw new HubDbQueryError(`HubDB's "${op === 'in' ? 'in' : 'nin'}" only works on NUMBER, SELECT and MULTISELECT columns${op === 'in' ? ' (and FOREIGN_ID)' : ''}, not ${type}; HubSpot returns no rows for it. Filter by hs_id, or check the rows in the template`);
      const vals = list(value).map((v) => scalar(type, v));
      if (!vals.length) throw new HubDbQueryError(`"${op === 'in' ? 'in' : 'nin'}" needs a list of numbers, such as "1,2"; HubSpot returns no rows without one`);
      params.push(...vals);
      const ph = vals.map(() => '?').join(', ');
      return op === 'in' ? `${col} IN (${ph})` : `${col} NOT IN (${ph})`;
    }
    case 'contains': params.push(value); return `instr(${col}, ?) > 0`;
    case 'icontains': params.push(value.toLowerCase()); return `instr(hubdb_lower(${col}), ?) > 0`;
    case 'startswith': params.push(value, value); return `substr(${col}, 1, length(?)) = ?`;
    case 'like': case 'not_like':
      if (type !== 'TEXT' && type !== 'RICHTEXT' && type !== 'URL' && type !== 'CODE') throw new HubDbQueryError(`"${op}" only works on text columns, not ${type}; HubSpot returns no rows for it`);
      params.push(value);
      return op === 'like' ? `(${col} != '' AND instr(${col}, ?) > 0)` : `(${col} != '' AND instr(${col}, ?) = 0)`;
  }
  throw new HubDbQueryError(`Unknown operator "${op}"`);
}
