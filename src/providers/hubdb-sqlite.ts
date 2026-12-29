// SPDX-License-Identifier: GPL-3.0-or-later
//
// A HubDB stand-in backed by SQLite (node:sqlite, no native modules).
//
// Layout:
//   hubdb_tables    one row per table (id, name, label, flags)
//   hubdb_columns   one row per column (type, options JSON, foreign table)
//   hubdb_rows_<id> one SQLite table per HubDB table; one SQLite column per
//                   HubDB column, plus hs_id / hs_path / hs_name / ... system
//                   columns. Structured types (SELECT, IMAGE, LOCATION, ...)
//                   are stored as JSON text so json_extract/json_each work.

import { DatabaseSync } from 'node:sqlite';
import {
  HubDbQueryError,
  type HubDbColumn, type HubDbColumnType, type HubDbOption, type HubDbProvider, type HubDbRow, type HubDbTable,
} from './types.ts';
import { parseDateString } from '../core/dates.ts';
import { buildSql, isJsonColumn, parseHubDbQuery, quoteIdent, rowTableName, sqliteType } from './hubdb-query.ts';

export interface ColumnDefinition {
  name: string;
  label?: string;
  type: HubDbColumnType | Lowercase<HubDbColumnType>;
  id?: number;
  /** Option names, or full option objects. */
  options?: Array<string | Partial<HubDbOption>>;
  foreignTableId?: number;
  /** Convenience for fixtures: resolved to foreignTableId at create time. */
  foreignTable?: string;
}

export interface TableDefinition {
  id?: number;
  name: string;
  label?: string;
  columns: ColumnDefinition[];
  useForPages?: boolean;
  allowChildTables?: boolean;
  enableChildTablePages?: boolean;
  dynamicMetaTags?: Record<string, number>;
  createdAt?: number | string;
  updatedAt?: number | string;
  publishedAt?: number | string;
}

/**
 * A row to insert. Column values can sit at the top level or under `values`
 * (the HubSpot API / `hs hubdb fetch` shape). System fields accept both the
 * API names (id, path, name, childTableId) and the HubL names (hs_id, ...).
 */
export type RowInput = Record<string, unknown> & {
  values?: Record<string, unknown>;
};

const VALID_TYPES = new Set<string>(['TEXT', 'RICHTEXT', 'URL', 'NUMBER', 'CURRENCY', 'BOOLEAN', 'DATE', 'DATETIME', 'SELECT', 'MULTISELECT', 'IMAGE', 'VIDEO', 'FILE', 'LOCATION', 'FOREIGN_ID', 'CODE', 'HUBSPOT_USER']);
const VALID_NAME = /^[a-z0-9_]+$/;
const SYSTEM_FIELDS = new Set(['id', 'hs_id', 'path', 'hs_path', 'name', 'hs_name', 'childTableId', 'hs_child_table_id', 'createdAt', 'hs_created_at', 'updatedAt', 'hs_updated_at', 'values', 'publishedAt']);

function toMs(v: unknown): number | null {
  if (v === null || v === undefined || (typeof v === 'string' && v.trim() === '')) return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
  if (v instanceof Date) return v.getTime();
  const s = String(v).trim();
  if (/^-?\d+$/.test(s)) return Number(s);
  const t = parseDateString(s);
  return Number.isNaN(t) ? null : t;
}

function haversineMiles(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 3958.7613;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(lat2 - lat1);
  const dLon = rad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export interface SqliteHubDbOptions {
  /** Open the file read-only, and don't create the schema (for rendering and querying). */
  readOnly?: boolean;
}

export class SqliteHubDb implements HubDbProvider {
  readonly db: DatabaseSync;
  private txDepth = 0;

  constructor(pathOrDb: string | DatabaseSync = ':memory:', opts: SqliteHubDbOptions = {}) {
    this.db = typeof pathOrDb === 'string' ? new DatabaseSync(pathOrDb, { readOnly: !!opts.readOnly }) : pathOrDb;
    // SQLite's lower() only folds ASCII; HubSpot compares Unicode text case-insensitively.
    this.db.function('hubdb_lower', { deterministic: true }, (v: unknown) => (typeof v === 'string' ? v.toLowerCase() : v) as string | null);
    this.db.function('hubdb_geo_distance', { deterministic: true }, (json: unknown, lat: unknown, lon: unknown, factor: unknown) => {
      if (typeof json !== 'string') return null;
      try {
        const loc = JSON.parse(json) as { lat?: number; long?: number; lon?: number };
        const lng = loc.long ?? loc.lon;
        if (typeof loc.lat !== 'number' || typeof lng !== 'number') return null;
        return haversineMiles(Number(lat), Number(lon), loc.lat, lng) * Number(factor);
      } catch { return null; }
    });
    if (opts.readOnly) return;
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS hubdb_tables (
        id INTEGER PRIMARY KEY,
        name TEXT NOT NULL UNIQUE,
        label TEXT NOT NULL,
        use_for_pages INTEGER NOT NULL DEFAULT 0,
        allow_child_tables INTEGER NOT NULL DEFAULT 0,
        enable_child_table_pages INTEGER NOT NULL DEFAULT 0,
        dynamic_meta_tags TEXT,
        created_at INTEGER, updated_at INTEGER, published_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS hubdb_columns (
        table_id INTEGER NOT NULL REFERENCES hubdb_tables(id) ON DELETE CASCADE,
        id INTEGER NOT NULL,
        name TEXT NOT NULL,
        label TEXT NOT NULL,
        type TEXT NOT NULL,
        options TEXT,
        foreign_table_id INTEGER,
        position INTEGER NOT NULL,
        PRIMARY KEY (table_id, name)
      );
    `);
  }

  close(): void { this.db.close(); }

  /**
   * Run fn in a transaction: everything it changes is kept, or nothing is.
   * Nests (as savepoints), so importers can wrap createTable + insertRows.
   */
  transaction<T>(fn: () => T): T {
    const sp = `hublocal_sp_${this.txDepth}`;
    this.db.exec(`SAVEPOINT ${sp}`);
    this.txDepth++;
    try {
      const out = fn();
      this.txDepth--;
      this.db.exec(`RELEASE ${sp}`);
      return out;
    } catch (e) {
      this.txDepth--;
      this.db.exec(`ROLLBACK TO ${sp}`);
      this.db.exec(`RELEASE ${sp}`);
      throw e;
    }
  }

  // ---- schema -----------------------------------------------------------

  private tableRow(idOrName: string | number): { id: number } | undefined {
    const s = String(idOrName).trim();
    const byId = /^\d+$/.test(s) ? this.db.prepare('SELECT id FROM hubdb_tables WHERE id = ?').get(Number(s)) : undefined;
    return (byId ?? this.db.prepare('SELECT id FROM hubdb_tables WHERE name = ?').get(s)) as { id: number } | undefined;
  }

  listTables(): HubDbTable[] {
    const rows = this.db.prepare('SELECT id FROM hubdb_tables ORDER BY id').all() as Array<{ id: number }>;
    return rows.map((r) => this.getTable(r.id)!);
  }

  getTable(idOrName: string | number): HubDbTable | null {
    const ref = this.tableRow(idOrName);
    if (!ref) return null;
    const t = this.db.prepare('SELECT * FROM hubdb_tables WHERE id = ?').get(ref.id) as Record<string, unknown>;
    const cols = this.db.prepare('SELECT * FROM hubdb_columns WHERE table_id = ? ORDER BY position').all(ref.id) as Array<Record<string, unknown>>;
    const count = this.db.prepare(`SELECT COUNT(*) AS n FROM ${quoteIdent(rowTableName(ref.id))}`).get() as { n: number };
    return {
      id: Number(t.id),
      name: String(t.name),
      label: String(t.label),
      useForPages: !!t.use_for_pages,
      allowChildTables: !!t.allow_child_tables,
      enableChildTablePages: !!t.enable_child_table_pages,
      dynamicMetaTags: t.dynamic_meta_tags ? JSON.parse(String(t.dynamic_meta_tags)) : undefined,
      createdAt: (t.created_at as number) ?? undefined,
      updatedAt: (t.updated_at as number) ?? undefined,
      publishedAt: (t.published_at as number) ?? undefined,
      rowCount: Number(count.n),
      columns: cols.map((c) => ({
        id: Number(c.id),
        name: String(c.name),
        label: String(c.label),
        type: String(c.type) as HubDbColumnType,
        ...(c.options ? { options: JSON.parse(String(c.options)) as HubDbOption[] } : {}),
        ...(c.foreign_table_id !== null ? { foreignTableId: Number(c.foreign_table_id) } : {}),
      })),
    };
  }

  /** Create (or with replace: true, recreate) a table. Returns the stored definition. */
  createTable(def: TableDefinition, opts: { replace?: boolean } = {}): HubDbTable {
    if (!VALID_NAME.test(def.name)) throw new HubDbQueryError(`Table name "${def.name}" must be lowercase letters, numbers and underscores`);
    const existing = this.tableRow(def.name) ?? (def.id ? this.tableRow(def.id) : undefined);
    if (existing && !opts.replace) throw new HubDbQueryError(`Table "${def.name}" already exists; import with --replace (replace: true in code) to overwrite it`);
    const now = Date.now();

    // The old table is dropped inside the transaction, so a bad definition leaves it in place.
    const id = this.transaction(() => {
      if (existing) this.dropTable(existing.id);
      const id = def.id ?? ((this.db.prepare('SELECT COALESCE(MAX(id), 0) + 1 AS id FROM hubdb_tables').get() as { id: number }).id);
      this.db.prepare(`INSERT INTO hubdb_tables (id, name, label, use_for_pages, allow_child_tables, enable_child_table_pages, dynamic_meta_tags, created_at, updated_at, published_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        id, def.name, def.label ?? def.name, def.useForPages ? 1 : 0, def.allowChildTables ? 1 : 0, def.enableChildTablePages ? 1 : 0,
        def.dynamicMetaTags ? JSON.stringify(def.dynamicMetaTags) : null,
        toMs(def.createdAt) ?? now, toMs(def.updatedAt) ?? now, toMs(def.publishedAt) ?? now,
      );

      const sqlCols: string[] = [];
      def.columns.forEach((c, i) => {
        const type = String(c.type).toUpperCase();
        if (!VALID_TYPES.has(type)) throw new HubDbQueryError(`Column "${c.name}" has unknown type "${c.type}"`);
        if (!VALID_NAME.test(c.name)) throw new HubDbQueryError(`Column name "${c.name}" must be lowercase letters, numbers and underscores`);
        if (c.name.startsWith('hs_')) throw new HubDbQueryError(`Column name "${c.name}" is reserved`);
        let foreignTableId = c.foreignTableId ?? null;
        if (c.foreignTable) {
          const ft = this.tableRow(c.foreignTable);
          if (!ft) throw new HubDbQueryError(`Foreign table "${c.foreignTable}" for column "${c.name}" does not exist yet`);
          foreignTableId = ft.id;
        }
        const options = c.options ? normalizeOptions(c.options) : (type === 'SELECT' || type === 'MULTISELECT' ? [] : null);
        this.db.prepare('INSERT INTO hubdb_columns (table_id, id, name, label, type, options, foreign_table_id, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
          id, c.id ?? i + 1, c.name, c.label ?? c.name, type, options ? JSON.stringify(options) : null, foreignTableId, i,
        );
        sqlCols.push(`${quoteIdent(c.name)} ${sqliteType(type as HubDbColumnType)}`);
      });

      this.db.exec(`CREATE TABLE ${quoteIdent(rowTableName(id))} (
        hs_id INTEGER PRIMARY KEY,
        hs_path TEXT,
        hs_name TEXT,
        hs_child_table_id INTEGER,
        hs_created_at INTEGER,
        hs_updated_at INTEGER,
        hs_order INTEGER NOT NULL DEFAULT 0
        ${sqlCols.length ? ', ' + sqlCols.join(', ') : ''}
      )`);
      this.db.exec(`CREATE INDEX ${quoteIdent(`hubdb_rows_${id}_path`)} ON ${quoteIdent(rowTableName(id))} (hs_path)`);
      return id;
    });
    return this.getTable(id)!;
  }

  dropTable(idOrName: string | number): void {
    const ref = this.tableRow(idOrName);
    if (!ref) return;
    this.db.exec(`DROP TABLE IF EXISTS ${quoteIdent(rowTableName(ref.id))}`);
    this.db.prepare('DELETE FROM hubdb_columns WHERE table_id = ?').run(ref.id);
    this.db.prepare('DELETE FROM hubdb_tables WHERE id = ?').run(ref.id);
  }

  // ---- rows -------------------------------------------------------------

  insertRows(idOrName: string | number, rows: RowInput[]): number {
    const table = this.getTable(idOrName);
    if (!table) throw new HubDbQueryError(`Table "${idOrName}" does not exist`);
    const cols = table.columns;
    const optionsChanged = new Set<HubDbColumn>();
    const rt = quoteIdent(rowTableName(table.id));
    const names = ['hs_id', 'hs_path', 'hs_name', 'hs_child_table_id', 'hs_created_at', 'hs_updated_at', 'hs_order', ...cols.map((c) => c.name)];
    const stmt = this.db.prepare(`INSERT OR REPLACE INTO ${rt} (${names.map(quoteIdent).join(', ')}) VALUES (${names.map(() => '?').join(', ')})`);
    let order = (this.db.prepare(`SELECT COALESCE(MAX(hs_order), 0) AS o FROM ${rt}`).get() as { o: number }).o;
    const now = Date.now();

    this.transaction(() => {
      rows.forEach((row, n) => {
        const where = `Row ${n + 1} of "${table.name}"`;
        const values: Record<string, unknown> = { ...(row.values ?? {}) };
        // API rows keep columns under `values`, next to metadata such as
        // isSoftEditable; only rows without `values` carry columns at the top level.
        if (row.values === undefined) for (const [k, v] of Object.entries(row)) if (!SYSTEM_FIELDS.has(k)) values[k] = v;
        const unknown = Object.keys(values).filter((k) => !cols.some((c) => c.name === k));
        if (unknown.length) throw new HubDbQueryError(`Unknown column(s) for table "${table.name}": ${unknown.join(', ')}`);
        const pick = (...keys: string[]) => { for (const k of keys) if (row[k] !== undefined && row[k] !== '') return row[k]; return null; };
        const id = pick('hs_id', 'id');
        if (id !== null && !/^\d+$/.test(String(id).trim())) throw new HubDbQueryError(`${where}: id "${id}" isn't a whole number`);
        const childTable = pick('hs_child_table_id', 'childTableId');
        if (childTable !== null && !/^\d+$/.test(String(childTable).trim())) throw new HubDbQueryError(`${where}: childTableId "${childTable}" isn't a whole number`);
        stmt.run(
          id === null ? null : Number(id),
          (pick('hs_path', 'path') as string | null) ?? null,
          (pick('hs_name', 'name') as string | null) ?? null,
          childTable === null || Number(childTable) === 0 ? null : Number(childTable),
          toMs(pick('hs_created_at', 'createdAt')) ?? now,
          toMs(pick('hs_updated_at', 'updatedAt')) ?? now,
          ++order,
          ...cols.map((c) => encodeValue(c, values[c.name], optionsChanged, where)),
        );
      });
      for (const c of optionsChanged) {
        this.db.prepare('UPDATE hubdb_columns SET options = ? WHERE table_id = ? AND name = ?').run(JSON.stringify(c.options), table.id, c.name);
      }
    });
    return rows.length;
  }

  getRows(idOrName: string | number, query?: string): HubDbRow[] {
    const table = this.getTable(idOrName);
    if (!table) throw new HubDbQueryError(`HubDB table "${idOrName}" does not exist`);
    const { sql, params } = buildSql(table, parseHubDbQuery(query), (tableId, rowId) => {
      if (!this.tableRow(tableId)) return null;
      return this.db.prepare(`SELECT 1 FROM ${quoteIdent(rowTableName(tableId))} WHERE hs_id = ?`).get(Number(rowId)) !== undefined;
    });
    const rows = this.db.prepare(sql).all(...params) as Array<Record<string, unknown>>;
    return rows.map((r) => this.decodeRow(table, r));
  }

  getRow(idOrName: string | number, rowId: number | string): HubDbRow | null {
    const table = this.getTable(idOrName);
    if (!table) throw new HubDbQueryError(`HubDB table "${idOrName}" does not exist`);
    const r = this.db.prepare(`SELECT * FROM ${quoteIdent(rowTableName(table.id))} WHERE hs_id = ?`).get(Number(rowId)) as Record<string, unknown> | undefined;
    return r ? this.decodeRow(table, r) : null;
  }

  getRowByPath(idOrName: string | number, path: string): HubDbRow | null {
    const table = this.getTable(idOrName);
    if (!table) throw new HubDbQueryError(`HubDB table "${idOrName}" does not exist`);
    const r = this.db.prepare(`SELECT * FROM ${quoteIdent(rowTableName(table.id))} WHERE hubdb_lower(hs_path) = hubdb_lower(?) ORDER BY hs_order LIMIT 1`).get(path) as Record<string, unknown> | undefined;
    return r ? this.decodeRow(table, r) : null;
  }

  private decodeRow(table: HubDbTable, r: Record<string, unknown>): HubDbRow {
    const row: HubDbRow = {
      hs_id: Number(r.hs_id),
      hs_path: (r.hs_path as string) ?? null,
      hs_name: (r.hs_name as string) ?? null,
      hs_child_table_id: r.hs_child_table_id === null ? null : Number(r.hs_child_table_id),
      hs_created_at: (r.hs_created_at as number) ?? null,
      hs_updated_at: (r.hs_updated_at as number) ?? null,
    };
    for (const c of table.columns) {
      const raw = r[c.name];
      if (c.type === 'FOREIGN_ID') {
        // Resolve foreign rows lazily so a template only pays for what it reads.
        let cache: unknown;
        Object.defineProperty(row, c.name, {
          enumerable: true,
          get: () => {
            if (cache === undefined) cache = this.resolveForeign(c, raw);
            return cache;
          },
        });
        continue;
      }
      row[c.name] = decodeValue(c, raw);
    }
    return row;
  }

  private resolveForeign(c: HubDbColumn, raw: unknown): unknown[] {
    let refs: Array<{ id: string; name?: string; type: string }> = [];
    try { refs = typeof raw === 'string' ? JSON.parse(raw) : []; } catch { /* stored by hand; treat as empty */ }
    if (!Array.isArray(refs)) return [];
    // A foreign table that isn't in the store (not imported yet) leaves the references as they are.
    if (!c.foreignTableId || !this.tableRow(c.foreignTableId)) return refs;
    return refs.map((ref) => this.getRow(c.foreignTableId!, ref.id) ?? ref);
  }
}

function normalizeOptions(opts: Array<string | Partial<HubDbOption>>): HubDbOption[] {
  return opts.map((o, i) => {
    if (typeof o === 'string') return { id: String(i + 1), name: o, label: o, type: 'option', order: i };
    const name = String(o.name ?? o.label ?? '');
    return { id: String(o.id ?? i + 1), name, label: o.label ?? name, type: 'option', order: o.order ?? i };
  });
}

function findOrAddOption(col: HubDbColumn, v: unknown, changed: Set<HubDbColumn>): HubDbOption | null {
  if (v === null || v === undefined || v === '') return null;
  col.options ??= [];
  let key: string;
  if (typeof v === 'object') {
    const o = v as Partial<HubDbOption>;
    const byId = o.id !== undefined ? col.options.find((x) => x.id === String(o.id)) : undefined;
    if (byId) return byId;
    key = String(o.name ?? o.label ?? o.id ?? '');
  } else key = String(v).trim();
  const found = col.options.find((x) => x.name === key || x.label === key || x.id === key);
  if (found) return found;
  // Unknown option: add it, as importing a CSV would otherwise be painful.
  const opt: HubDbOption = { id: String(col.options.reduce((m, x) => Math.max(m, Number(x.id) || 0), 0) + 1), name: key, label: key, type: 'option', order: col.options.length };
  col.options.push(opt);
  changed.add(col);
  return opt;
}

function encodeValue(col: HubDbColumn, v: unknown, changed: Set<HubDbColumn>, where: string): string | number | null {
  if (v === undefined || v === null || (v === '' && col.type !== 'TEXT' && col.type !== 'RICHTEXT')) return null;
  switch (col.type) {
    case 'NUMBER': case 'CURRENCY': {
      const n = Number(v);
      return Number.isNaN(n) ? null : n;
    }
    case 'BOOLEAN':
      if (typeof v === 'string') return ['true', '1', 'yes', 'y'].includes(v.trim().toLowerCase()) ? 1 : 0;
      return v ? 1 : 0;
    case 'DATE': case 'DATETIME': {
      if (typeof v === 'string' && v.trim() === '') return null;
      const ms = toMs(v);
      if (ms === null || Number.isNaN(ms)) throw new HubDbQueryError(`${where}: ${col.type} column "${col.name}" needs an ISO 8601 date (2026-01-02, 2026-01-02T10:30:00Z) or milliseconds since 1970, got ${JSON.stringify(v)}`);
      return ms;
    }
    case 'SELECT': {
      const o = findOrAddOption(col, v, changed);
      return o ? JSON.stringify(o) : null;
    }
    case 'MULTISELECT': {
      const items = Array.isArray(v) ? v : String(v).split(',').map((s) => s.trim()).filter(Boolean);
      return JSON.stringify(items.map((x) => findOrAddOption(col, x, changed)).filter(Boolean));
    }
    case 'IMAGE': {
      const img = typeof v === 'string' ? { url: v } : (v as Record<string, unknown>);
      // fileId is the image's id in the file manager; the HubDB API returns it, and HubSpot prints it.
      return JSON.stringify({ url: img.url ?? '', width: img.width ?? null, height: img.height ?? null, altText: img.altText ?? img.alt ?? '', fileId: img.fileId ?? null, type: 'image' });
    }
    case 'LOCATION': {
      let lat: number, lng: number;
      if (typeof v === 'string') [lat, lng] = v.split(',').map(Number);
      else { const o = v as Record<string, unknown>; lat = Number(o.lat); lng = Number(o.long ?? o.lon ?? o.lng); }
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) throw new HubDbQueryError(`${where}: LOCATION column "${col.name}" needs a latitude and a longitude ("lat,long"), got ${JSON.stringify(v)}`);
      return JSON.stringify({ lat, long: lng, type: 'location' });
    }
    case 'FOREIGN_ID': {
      const items = Array.isArray(v) ? v : String(v).split(',').map((s) => s.trim()).filter(Boolean);
      return JSON.stringify(items.map((x) => (typeof x === 'object' && x ? { id: String((x as { id: unknown }).id), name: (x as { name?: string }).name, type: 'foreignid' } : { id: String(x), type: 'foreignid' })));
    }
    case 'VIDEO': case 'FILE': case 'HUBSPOT_USER':
      return typeof v === 'string' ? JSON.stringify({ url: v }) : JSON.stringify(v);
    default:
      return typeof v === 'string' ? v : typeof v === 'object' ? JSON.stringify(v) : String(v);
  }
}

function decodeValue(col: HubDbColumn, raw: unknown): unknown {
  if (raw === null || raw === undefined) return col.type === 'MULTISELECT' ? [] : null;
  if (col.type === 'BOOLEAN') return Number(raw) === 1;
  if (isJsonColumn(col.type)) {
    try {
      const v = JSON.parse(String(raw));
      if (col.type === 'LOCATION' && v && typeof v === 'object') v.lon = v.long;
      return v;
    } catch { return raw; }
  }
  return raw;
}
