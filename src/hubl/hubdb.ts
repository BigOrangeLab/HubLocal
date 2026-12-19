// SPDX-License-Identifier: GPL-3.0-or-later
//
// HubL's HubDB functions, backed by whichever HubDbProvider is configured:
//   hubdb_table_rows(table, query)   list of rows
//   hubdb_table_row(table, row_id)   one row or null
//   hubdb_table(table)               table metadata
//   hubdb_table_column(table, col)   column metadata (+ getOptionByName)

import type { Environment, RenderContext } from '../core/environment.ts';
import type { HubDbColumn, HubDbOption, HubDbProvider, HubDbRow, HubDbTable } from '../providers/types.ts';
import { toStr, TO_STRING } from '../core/runtime.ts';

// ---- How HubSpot presents row values (checked on a live portal) -----------
//
// Providers return plain data; these views give it the shape and printed form
// HubL sees on HubSpot:
//   BOOLEAN      1 / 0 (numbers, not booleans)
//   SELECT       an option that prints as {id=1, name='alpha', order=0, label='Alpha'}
//   MULTISELECT  a list of those, or none when empty
//   IMAGE        {url, width, height, altText, fileId, type}, printed as
//                Image{width=710,height=442,url='...',altText='...',fileId=123}
//   LOCATION     {lat, lon, type}, printed as {lat=42.36, lon=-71.06}
//   FOREIGN_ID   a list of the referenced rows (presented the same way)
//   hs_child_table_id  0 when there is no child table

const quoteStr = (v: unknown) => (typeof v === 'string' ? `'${v}'` : toStr(v));

function optionView(o: HubDbOption) {
  const id = /^\d+$/.test(String(o.id)) ? Number(o.id) : o.id;
  return {
    id, name: o.name, label: o.label, type: 'option', order: o.order,
    [TO_STRING]: () => `{id=${id}, name=${quoteStr(o.name)}, order=${o.order}, label=${quoteStr(o.label)}}`,
  };
}

/** Location values from HubDB rows, which |geo_distance measures (a plain dict isn't one). */
export const hubdbLocations = new WeakSet<object>();

function locationView(v: { lat: number; long?: number; lon?: number }) {
  const lon = v.lon ?? v.long;
  const view = { lat: v.lat, lon, type: 'location', [TO_STRING]: () => `{lat=${toStr(v.lat)}, lon=${toStr(lon)}}` };
  hubdbLocations.add(view);
  return view;
}

type ImageValue = { url?: unknown; width?: unknown; height?: unknown; altText?: unknown; fileId?: unknown };

/**
 * An IMAGE cell. HubSpot prints it as a Java object:
 * Image{width=710,height=442,url='https://...',altText='...',fileId=123}, with
 * no spaces and the text unescaped (seen on a live page). How an image without
 * alt text or a file id prints hasn't been checked; this follows Java's string
 * concatenation (null for a missing number, 'null' for missing text).
 */
function imageView(v: ImageValue) {
  const num = (x: unknown) => (x === null || x === undefined ? 'null' : toStr(x));
  const text = (x: unknown) => `'${x === null || x === undefined ? 'null' : toStr(x)}'`;
  return {
    ...v,
    fileId: v.fileId ?? null,
    type: 'image',
    [TO_STRING]: () => `Image{width=${num(v.width)},height=${num(v.height)},url=${text(v.url)},altText=${text(v.altText)},fileId=${num(v.fileId)}}`,
  };
}

type TableLookup = (id: number) => HubDbTable | null;

function valueView(c: HubDbColumn, v: unknown, tables: TableLookup): unknown {
  if (v === null || v === undefined) return null;
  switch (c.type) {
    case 'BOOLEAN': return v === true || v === 1 || v === '1' ? 1 : 0;
    case 'SELECT': return typeof v === 'object' ? optionView(v as HubDbOption) : v;
    case 'MULTISELECT': return Array.isArray(v) && v.length ? v.map((o) => optionView(o as HubDbOption)) : null;
    case 'IMAGE': return typeof v === 'object' ? imageView(v as ImageValue) : v;
    case 'LOCATION': return typeof v === 'object' ? locationView(v as { lat: number; long?: number }) : v;
    case 'FOREIGN_ID': {
      if (!Array.isArray(v)) return v;
      const ft = c.foreignTableId ? tables(c.foreignTableId) : null;
      return v.map((r) => (ft && r && typeof r === 'object' && 'hs_id' in r ? rowView(r as HubDbRow, ft, tables) : r));
    }
    default: return v;
  }
}

export function rowView(row: HubDbRow, table: HubDbTable, tables: TableLookup): Record<string, unknown> {
  // Copy without reading FOREIGN_ID columns: spreading the row would run the
  // provider's lazy getters (and recurse forever through self-referencing tables).
  const foreign = new Set(table.columns.filter((c) => c.type === 'FOREIGN_ID').map((c) => c.name));
  const view: Record<string, unknown> = {};
  for (const k of Object.keys(row)) if (!foreign.has(k)) view[k] = row[k];
  view.hs_child_table_id = row.hs_child_table_id ?? 0;
  for (const c of table.columns) {
    if (c.type === 'FOREIGN_ID') {
      // Keep foreign rows lazy, as the provider does.
      let cache: unknown;
      let done = false;
      Object.defineProperty(view, c.name, {
        enumerable: true,
        get: () => {
          if (!done) { cache = valueView(c, row[c.name], tables); done = true; }
          return cache;
        },
      });
    } else view[c.name] = valueView(c, row[c.name], tables);
  }
  return view;
}

/** What HubSpot returns from hubdb_table_row for a row that doesn't exist: an empty, truthy row. */
function missingRow(table: HubDbTable): Record<string | symbol, unknown> {
  const view: Record<string | symbol, unknown> = { hs_id: 0, hs_path: null, hs_name: null, hs_child_table_id: 0, hs_created_at: null, hs_updated_at: null };
  for (const c of table.columns) view[c.name] = null;
  view[TO_STRING] = () => '{id=0}';
  return view;
}

function columnView(c: HubDbColumn) {
  return {
    ...c,
    options: c.options?.map(optionView),
    foreign_table_id: c.foreignTableId ?? null,
    getOptionByName: (name: unknown) => {
      const o = c.options?.find((x) => x.name === toStr(name));
      return o ? optionView(o) : null;
    },
  };
}

function tableView(t: HubDbTable) {
  return {
    id: t.id,
    name: t.name,
    label: t.label,
    columns: t.columns.map(columnView),
    row_count: t.rowCount,
    rowCount: t.rowCount,
    created_at: t.createdAt ?? null,
    updated_at: t.updatedAt ?? null,
    published_at: t.publishedAt ?? null,
    use_for_pages: t.useForPages,
    allow_child_tables: t.allowChildTables,
    enable_child_table_pages: t.enableChildTablePages,
  };
}

/** Each environment's HubDB provider, for hubDbRowColumns. */
const providers = new WeakMap<Environment, HubDbProvider | undefined>();
const WARNED_ROWS = 'hubdbrow-warned';

/**
 * The row a module's hubdbrow value points to, as hubdb_table_row gives it
 * (hs_name, hs_path and every column): HubSpot puts it in the value's
 * `columns` on a published page. Null, with one warning per module, table, row
 * and render, when the table or row isn't loaded. Not counted against any
 * per-page HubDB call limit (HubLocal enforces none).
 */
export function hubDbRowColumns(ctx: RenderContext, table: unknown, rowId: unknown, where: string, line?: number): Record<string, unknown> | null {
  const p = providers.get(ctx.env);
  let problem: string;
  let advice = '; load the table with "hublocal hubdb import" or "hublocal hubdb pull"';
  try {
    const t = p?.getTable(toStr(table)) ?? null;
    const r = t ? p!.getRow(t.id, toStr(rowId)) : null;
    if (t && r) {
      const seen = new Map<number, HubDbTable | null>();
      return rowView(r, t, (id) => {
        if (!seen.has(id)) seen.set(id, p!.getTable(id));
        return seen.get(id)!;
      });
    }
    problem = !p ? 'no HubDB data source is configured'
      : !t ? `HubDB table "${toStr(table)}" does not exist`
      : `there's no row ${toStr(rowId)} in table "${t.name}"`;
  } catch (e) {
    problem = `reading it failed (${(e as Error).message})`;
    advice = '';
  }
  let warned = ctx.extras.get(WARNED_ROWS) as Set<string> | undefined;
  if (!warned) ctx.extras.set(WARNED_ROWS, warned = new Set());
  const key = `${where}\n${toStr(table)}\n${toStr(rowId)}`;
  if (!warned.has(key)) {
    warned.add(key);
    ctx.warn(`${where}: a hubdbrow value gets the row's values as columns, and ${problem}, so its columns are empty${advice}`, line);
  }
  return null;
}

/** HubSpot's documented per-page limit on each of these functions. */
export const HUBDB_CALL_LIMIT = 10;
const LIMITED = new Set(['hubdb_table_rows', 'hubdb_table_row', 'hubdb_table']);
const CALL_COUNTS = 'hubdb-call-counts';

/**
 * Count a call to a limited HubDB function across the whole render (layouts,
 * includes and modules share ctx.extras) and warn once per function when it
 * passes HubSpot's limit. Rendering doesn't change: whether published pages
 * drop the extra calls is unverified (docs/fidelity.md).
 */
function countCall(ctx: RenderContext, fn: string): void {
  if (!LIMITED.has(fn)) return;
  let counts = ctx.extras.get(CALL_COUNTS) as Map<string, number> | undefined;
  if (!counts) ctx.extras.set(CALL_COUNTS, counts = new Map());
  const n = (counts.get(fn) ?? 0) + 1;
  counts.set(fn, n);
  if (n === HUBDB_CALL_LIMIT + 1) {
    ctx.warn(`${fn}: call ${n} on this page; HubSpot limits ${fn} to ${HUBDB_CALL_LIMIT} calls per page, and calls past the limit may return nothing on a published page. Fetch the rows in one call instead (for example hubdb_table_rows(table, "hs_id__in=1,2,3")) and pick from the list`);
  }
}

export function registerHubDb(env: Environment, provider: HubDbProvider | undefined): void {
  providers.set(env, provider);
  const guard = <T>(ctx: RenderContext, fn: string, fallback: T, run: (p: HubDbProvider) => T): T => {
    countCall(ctx, fn);
    if (!provider) { ctx.warn(`${fn}: no HubDB data source configured`); return fallback; }
    try { return run(provider); } catch (e) {
      ctx.warn(`${fn}: ${(e as Error).message}`);
      return fallback;
    }
  };

  const lookup = (p: HubDbProvider): TableLookup => {
    const seen = new Map<number, HubDbTable | null>();
    return (id) => {
      if (!seen.has(id)) seen.set(id, p.getTable(id));
      return seen.get(id)!;
    };
  };

  env.addGlobal('hubdb_table_rows', function (this: RenderContext, table: unknown, query?: unknown) {
    return guard(this, 'hubdb_table_rows', [] as unknown[], (p) => {
      const t = p.getTable(toStr(table));
      if (!t) {
        // HubSpot returns nothing at all here (not an empty list).
        this.warn(`hubdb_table_rows: HubDB table "${toStr(table)}" does not exist`);
        return null;
      }
      const tables = lookup(p);
      return p.getRows(t.id, query === undefined ? '' : toStr(query)).map((r) => rowView(r, t, tables));
    });
  });
  env.addGlobal('hubdb_table_row', function (this: RenderContext, table: unknown, rowId: unknown) {
    return guard(this, 'hubdb_table_row', null as unknown, (p) => {
      const t = p.getTable(toStr(table));
      if (!t) throw new Error(`HubDB table "${toStr(table)}" does not exist`);
      const r = p.getRow(t.id, toStr(rowId));
      if (r) return rowView(r, t, lookup(p));
      this.warn(`hubdb_table_row: no row ${toStr(rowId)} in table "${t.name}". HubSpot returns an empty row (hs_id 0) that is still truthy; test row.hs_id instead`);
      return missingRow(t);
    });
  });
  env.addGlobal('hubdb_table', function (this: RenderContext, table: unknown) {
    return guard(this, 'hubdb_table', null as unknown, (p) => {
      const t = p.getTable(toStr(table));
      if (!t) throw new Error(`table "${toStr(table)}" does not exist`);
      return tableView(t);
    });
  });
  env.addGlobal('hubdb_table_column', function (this: RenderContext, table: unknown, column: unknown) {
    return guard(this, 'hubdb_table_column', null as unknown, (p) => {
      const t = p.getTable(toStr(table));
      if (!t) throw new Error(`table "${toStr(table)}" does not exist`);
      const c = t.columns.find((x) => x.name === toStr(column) || String(x.id) === toStr(column));
      return c ? columnView(c) : null;
    });
  });
}
