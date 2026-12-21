// SPDX-License-Identifier: GPL-3.0-or-later
//
// Loading data into the SQLite HubDB store from:
//   - the JSON that `hs hubdb fetch` writes (no extra auth needed)
//   - HubSpot API v3 responses (table object, optionally with rows/results)
//   - CSV files (types inferred, or given explicitly)
//   - the live HubSpot API (pullTable, pullAllTables), using a service key /
//     private app token, or the HubSpot CLI's own login (`hs api`)

import { execFile } from 'node:child_process';
import type { SqliteHubDb, TableDefinition, ColumnDefinition, RowInput } from './hubdb-sqlite.ts';
import type { HubDbColumnType, HubDbTable } from './types.ts';

interface JsonTable {
  id?: number | string;
  name: string;
  label?: string;
  columns?: Array<Record<string, unknown>>;
  rows?: RowInput[];
  results?: RowInput[];
  useForPages?: boolean;
  allowChildTables?: boolean;
  enableChildTablePages?: boolean;
  dynamicMetaTags?: Record<string, number>;
  createdAt?: string | number;
  updatedAt?: string | number;
  publishedAt?: string | number;
}

export interface ImportOptions {
  /** Drop and recreate tables that already exist. */
  replace?: boolean;
  /** Override the table name (single-table imports only). */
  name?: string;
  /** Set the table id when the file has none, as `hs hubdb fetch` files don't (single-table imports only). */
  id?: number;
  /** Called with advice about the data, such as missing ids. */
  onWarning?: (message: string) => void;
}

const isId = (v: unknown) => v !== undefined && v !== null && /^\d+$/.test(String(v).trim());

function toColumn(c: Record<string, unknown>): ColumnDefinition {
  return {
    name: String(c.name),
    label: c.label !== undefined ? String(c.label) : undefined,
    type: String(c.type).toUpperCase() as HubDbColumnType,
    id: c.id !== undefined ? Number(c.id) : undefined,
    options: Array.isArray(c.options) ? (c.options as ColumnDefinition['options']) : undefined,
    foreignTableId: c.foreignTableId !== undefined ? Number(c.foreignTableId) : undefined,
  };
}

/** Import one table or many (array, or { tables: [...] }). Returns the imported tables. */
export function importJson(store: SqliteHubDb, data: unknown, opts: ImportOptions = {}): HubDbTable[] {
  const tables: JsonTable[] = Array.isArray(data)
    ? (data as JsonTable[])
    : data && typeof data === 'object' && Array.isArray((data as { tables?: unknown }).tables)
      ? (data as { tables: JsonTable[] }).tables
      : [data as JsonTable];
  if (opts.name && tables.length !== 1) throw new Error('--name only works when importing a single table');
  if (opts.id !== undefined && tables.length !== 1) throw new Error('--id only works when importing a single table');
  if (opts.id !== undefined && !isId(opts.id)) throw new Error(`--id must be a whole number, got "${opts.id}"`);

  // All tables, or none: a bad table or row leaves the store as it was.
  return store.transaction(() => tables.map((t) => {
    if (!t || typeof t !== 'object' || !t.name) throw new Error('Each table needs at least a "name"');
    if (!Array.isArray(t.columns)) throw new Error(`Table "${t.name}" has no "columns" array`);
    if (t.id !== undefined && !isId(t.id)) throw new Error(`Table "${t.name}" has id "${t.id}", which isn't a whole number`);
    const rows = t.rows ?? t.results ?? [];
    const id = opts.id ?? (isId(t.id) ? Number(t.id) : undefined);
    const missingRowIds = rows.filter((r) => !isId(r.id ?? r.hs_id)).length;
    if (id === undefined || missingRowIds) {
      const what = id === undefined && missingRowIds ? 'table id or row ids' : id === undefined ? 'table id' : `ids for ${missingRowIds} of ${rows.length} rows`;
      opts.onWarning?.(`Table "${t.name}" has no ${what} (files from "hs hubdb fetch" don't), so new ones were made up. `
        + 'Templates that look tables or rows up by HubSpot id, and FOREIGN_ID columns, won\'t find them. '
        + 'Use "hublocal hubdb pull", or import the API\'s JSON (GET /cms/v3/hubdb/tables/<id> plus its /rows).');
    }
    const def: TableDefinition = {
      id,
      name: opts.name ?? t.name,
      label: t.label,
      columns: t.columns.map(toColumn),
      useForPages: t.useForPages,
      allowChildTables: t.allowChildTables,
      enableChildTablePages: t.enableChildTablePages,
      dynamicMetaTags: t.dynamicMetaTags,
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
      publishedAt: t.publishedAt,
    };
    const table = store.createTable(def, { replace: opts.replace });
    if (rows.length) store.insertRows(table.id, rows);
    return store.getTable(table.id)!;
  }));
}

// ---- CSV ------------------------------------------------------------------

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let i = 0;
  let quoted = false;
  const src = text.replace(/^﻿/, '');
  while (i < src.length) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') { field += '"'; i += 2; continue; }
        quoted = false; i++; continue;
      }
      field += c; i++; continue;
    }
    if (c === '"' && field === '') { quoted = true; i++; continue; }
    if (c === ',') { row.push(field); field = ''; i++; continue; }
    if (c === '\r' && src[i + 1] === '\n') i++;
    if (c === '\n' || c === '\r') { row.push(field); rows.push(row); row = []; field = ''; i++; continue; }
    field += c; i++;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.length > 1 || r[0] !== '');
}

function inferType(values: string[]): HubDbColumnType {
  const vals = values.filter((v) => v.trim() !== '');
  if (!vals.length) return 'TEXT';
  if (vals.every((v) => /^(true|false)$/i.test(v.trim()))) return 'BOOLEAN';
  // Leading zeros (zip codes, SKUs) mean the column is really text.
  if (vals.every((v) => /^-?\d+(\.\d+)?$/.test(v.trim())) && !vals.some((v) => /^-?0\d/.test(v.trim()))) return 'NUMBER';
  if (vals.every((v) => /^\d{4}-\d{2}-\d{2}$/.test(v.trim()))) return 'DATE';
  if (vals.every((v) => /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(v.trim()))) return 'DATETIME';
  if (vals.every((v) => /^https?:\/\/\S+\.(png|jpe?g|gif|webp|svg|avif)(\?\S*)?$/i.test(v.trim()))) return 'IMAGE';
  if (vals.every((v) => /^https?:\/\//i.test(v.trim()))) return 'URL';
  if (vals.some((v) => /<[a-z][\s\S]*>/i.test(v))) return 'RICHTEXT';
  return 'TEXT';
}

export interface CsvImportOptions extends ImportOptions {
  name: string;
  label?: string;
  /** Explicit column types, e.g. { category: 'SELECT', tags: 'MULTISELECT' }. */
  types?: Record<string, HubDbColumnType>;
}

const CSV_SYSTEM = new Set(['hs_id', 'hs_path', 'hs_name', 'hs_child_table_id', 'path', 'name', 'id']);

/** Import a CSV. Columns named hs_path / hs_name / hs_id (or path / name / id) fill system fields. */
export function importCsv(store: SqliteHubDb, text: string, opts: CsvImportOptions): HubDbTable {
  const [header, ...body] = parseCsv(text);
  if (!header) throw new Error('CSV is empty');
  const names = header.map((h) => h.trim());
  // hs_* headers match in any case; plain id/path/name only in lower case, as "Name" is often a data column.
  const sysKey = (n: string) => (/^hs_/i.test(n) ? n.toLowerCase() : n);
  const isSystem = (n: string) => CSV_SYSTEM.has(sysKey(n));
  const dataCols = names.filter((n) => !isSystem(n));
  const sanitize = (n: string) => n.toLowerCase().replace(/[^a-z0-9_]+/g, '_');
  for (const t of Object.keys(opts.types ?? {})) {
    if (!dataCols.includes(t) && !dataCols.some((n) => sanitize(n) === t)) {
      throw new Error(`--type names column "${t}", but the CSV has no such column (it has: ${dataCols.join(', ')})`);
    }
  }
  const seen = new Map<string, string>();
  const columns: ColumnDefinition[] = dataCols.map((n) => {
    const idx = names.indexOf(n);
    const name = sanitize(n);
    if (seen.has(name)) throw new Error(`CSV columns "${seen.get(name)}" and "${n}" would both be called "${name}"; rename one`);
    seen.set(name, n);
    return {
      name,
      label: n,
      type: opts.types?.[n] ?? opts.types?.[name] ?? inferType(body.map((r) => r[idx] ?? '')),
    };
  });
  const lowerNames = names.map(sysKey);
  return store.transaction(() => {
    const table = store.createTable({ id: opts.id, name: opts.name, label: opts.label ?? opts.name, columns, useForPages: lowerNames.includes('hs_path') || lowerNames.includes('path') }, { replace: opts.replace });
    const rows: RowInput[] = body.map((r) => {
      // Column values go under `values` so a column called "name" or "path" can't be mistaken for a system field.
      const values: Record<string, unknown> = {};
      const row: RowInput = { values };
      names.forEach((n, i) => {
        const v = r[i] ?? '';
        if (isSystem(n)) { const k = sysKey(n); if (v !== '') row[k.startsWith('hs_') ? k : `hs_${k}`] = v; return; }
        values[columns[dataCols.indexOf(n)].name] = v;
      });
      return row;
    });
    store.insertRows(table.id, rows);
    return store.getTable(table.id)!;
  });
}

// ---- live API -------------------------------------------------------------

/** Fetches a HubSpot API path (such as /cms/v3/hubdb/tables) and returns the parsed JSON. */
export type ApiGet = (path: string) => Promise<Record<string, unknown>>;

export interface PullOptions extends ImportOptions {
  /** A service key or private app token with the hubdb scope. Not needed when `get` is given. */
  token?: string;
  /** How to call the API; see tokenApi and hsCliApi. Defaults to tokenApi(token). */
  get?: ApiGet;
  /** Pull the draft version instead of the published one. */
  draft?: boolean;
  baseUrl?: string;
  fetch?: typeof fetch;
}

/** What a 403 or 404 means for the API being called; the defaults are HubDB's. */
export interface ApiHints { forbidden?: string; notFound?: string }

/** Call the API directly with a bearer token. */
export function tokenApi(token: string, baseUrl = 'https://api.hubapi.com', doFetch: typeof fetch = fetch, hints: ApiHints = {}): ApiGet {
  const base = baseUrl.replace(/\/$/, '');
  return async (path) => {
    const res = await doFetch(base + path, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
    if (!res.ok) {
      const hint = res.status === 401 ? ' (the token is missing, expired or revoked)'
        : res.status === 403 ? ` (${hints.forbidden ?? 'the token needs the hubdb scope'})`
        : res.status === 404 ? ` (${hints.notFound ?? 'no such table; check the name or id, and use --draft for a table that was never published'})`
        : res.status === 429 ? ' (rate limited; try again in a moment)'
        : '';
      throw new Error(`HubSpot API ${res.status}${hint} for ${path}: ${(await res.text()).slice(0, 300)}`);
    }
    return res.json() as Promise<Record<string, unknown>>;
  };
}

/**
 * Call the API through the HubSpot CLI (`hs api <path> --account <account> --json`),
 * so the CLI's own login is used and no token is handled here.
 */
export function hsCliApi(account: string, hsCommand = 'hs'): ApiGet {
  return (path) => new Promise((resolve, reject) => {
    execFile(hsCommand, ['api', path, '--account', account, '--json'], { maxBuffer: 256 * 1024 * 1024 }, (err, stdout, stderr) => {
      let body: Record<string, unknown> | undefined;
      try { body = JSON.parse(stdout); } catch { /* not JSON */ }
      if (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return reject(new Error(`couldn't run "${hsCommand}"; install the HubSpot CLI (npm install -g @hubspot/cli) or use HUBSPOT_ACCESS_TOKEN`));
        const msg = (body?.message as string | undefined) ?? (String(stderr).trim().split('\n').pop() || err.message);
        return reject(new Error(`hs api ${path}: ${msg}`));
      }
      if (!body) return reject(new Error(`hs api ${path} didn't return JSON`));
      resolve(body);
    });
  });
}

function apiFor(opts: PullOptions): ApiGet {
  if (opts.get) return opts.get;
  if (!opts.token) throw new Error('pullTable needs a token or a get function');
  return tokenApi(opts.token, opts.baseUrl, opts.fetch);
}

/** Every page of a paged v3 list endpoint. */
export async function allPages(get: ApiGet, path: string): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  let after: string | undefined;
  const sep = path.includes('?') ? '&' : '?';
  do {
    const page = await get(`${path}${after ? `${sep}after=${encodeURIComponent(after)}` : ''}`);
    out.push(...((page.results as Record<string, unknown>[]) ?? []));
    after = (page.paging as { next?: { after?: string } } | undefined)?.next?.after;
    if (after !== undefined) {
      if (seen.has(after)) throw new Error(`HubSpot returned the same page cursor twice for ${path}; stopping`);
      seen.add(after);
    }
  } while (after);
  return out;
}

async function fetchTable(get: ApiGet, idOrName: string | number, draft: boolean): Promise<Record<string, unknown>> {
  const d = draft ? '/draft' : '';
  const t = encodeURIComponent(String(idOrName));
  const table = await get(`/cms/v3/hubdb/tables/${t}${d}`);
  const rows = await allPages(get, `/cms/v3/hubdb/tables/${t}/rows${d}?limit=1000`);
  return { ...table, rows };
}

/**
 * Copy a table (schema + all rows, with HubSpot's ids) from the HubDB v3 API
 * into the store. Everything is fetched before the store is touched.
 */
export async function pullTable(store: SqliteHubDb, idOrName: string | number, opts: PullOptions): Promise<HubDbTable> {
  const data = await fetchTable(apiFor(opts), idOrName, !!opts.draft);
  return importJson(store, data, opts)[0];
}

/** Copy every HubDB table in the account. */
export async function pullAllTables(store: SqliteHubDb, opts: PullOptions): Promise<HubDbTable[]> {
  if (opts.name || opts.id !== undefined) throw new Error('--name and --id only work when pulling a single table');
  const get = apiFor(opts);
  const list = await allPages(get, `/cms/v3/hubdb/tables${opts.draft ? '/draft' : ''}?limit=1000`);
  const tables = [];
  for (const t of list) tables.push(await fetchTable(get, String(t.id), !!opts.draft));
  return importJson(store, tables, opts);
}
