// SPDX-License-Identifier: GPL-3.0-or-later
//
// SQLite store for blogs, posts, authors and tags. Each object keeps the CMS
// v3 API's fields as JSON (one table, by kind), since local blogs are small
// and the HubL layer filters and sorts them itself.

import { DatabaseSync } from 'node:sqlite';
import type { BlogKind, BlogObject, BlogProvider } from './types.ts';

export const BLOG_KINDS: readonly BlogKind[] = ['blog', 'post', 'author', 'tag'];

export interface SqliteBlogOptions {
  /** Open the file read-only, and don't create the schema (for rendering). */
  readOnly?: boolean;
}

/** Ids sort as numbers when they are numbers (HubSpot's are). */
function compare(a: BlogObject, b: BlogObject): number {
  const num = /^\d+$/;
  if (num.test(a.id) && num.test(b.id)) { const x = BigInt(a.id); const y = BigInt(b.id); return x < y ? -1 : x > y ? 1 : 0; }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export class SqliteBlog implements BlogProvider {
  readonly db: DatabaseSync;
  private readonly ready: boolean;

  constructor(pathOrDb: string | DatabaseSync = ':memory:', opts: SqliteBlogOptions = {}) {
    this.db = typeof pathOrDb === 'string' ? new DatabaseSync(pathOrDb, { readOnly: !!opts.readOnly }) : pathOrDb;
    if (!opts.readOnly) {
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS blog_objects (
          kind TEXT NOT NULL,
          id TEXT NOT NULL,
          data TEXT NOT NULL,
          PRIMARY KEY (kind, id)
        );
      `);
    }
    // A database made by "hubdb import" alone has no blog table: it reads as empty.
    this.ready = !!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'blog_objects'").get();
  }

  close(): void { this.db.close(); }

  /** Add or replace objects of a kind. Each needs an "id". */
  put(kind: BlogKind, objects: Record<string, unknown>[]): void {
    const stmt = this.db.prepare('INSERT OR REPLACE INTO blog_objects (kind, id, data) VALUES (?, ?, ?)');
    this.tx(() => {
      for (const o of objects) {
        if (o === null || typeof o !== 'object' || o.id === undefined || o.id === null || o.id === '') throw new Error(`a blog ${kind} has no "id"`);
        stmt.run(kind, String(o.id), JSON.stringify({ ...o, id: String(o.id) }));
      }
    });
  }

  /** Remove every object of a kind. */
  clear(kind: BlogKind): void {
    this.db.prepare('DELETE FROM blog_objects WHERE kind = ?').run(kind);
  }

  private tx(fn: () => void): void {
    this.db.exec('BEGIN');
    try { fn(); this.db.exec('COMMIT'); } catch (e) { this.db.exec('ROLLBACK'); throw e; }
  }

  list(kind: BlogKind): BlogObject[] {
    if (!this.ready) return [];
    return this.db.prepare('SELECT id, data FROM blog_objects WHERE kind = ?').all(kind)
      .map((r) => ({ id: String(r.id), data: JSON.parse(String(r.data)) as Record<string, unknown> })).sort(compare);
  }

  get(kind: BlogKind, id: string): BlogObject | null {
    if (!this.ready) return null;
    const r = this.db.prepare('SELECT id, data FROM blog_objects WHERE kind = ? AND id = ?').get(kind, String(id));
    return r ? { id: String(r.id), data: JSON.parse(String(r.data)) as Record<string, unknown> } : null;
  }
}
