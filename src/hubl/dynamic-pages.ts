// SPDX-License-Identifier: GPL-3.0-or-later
//
// HubDB dynamic pages. On HubSpot a page can take a HubDB table as its data
// source: /prefix lists the rows, /prefix/{hs_path} shows one row, and with
// child tables /prefix/{hs_path}/{child hs_path} shows a row of the child
// table that the parent row names in hs_child_table_id. The template sees:
//   dynamic_page_hubdb_table_id  the page's table id
//   dynamic_page_hubdb_row       the row for this URL (none on the listing page)
//   dynamic_page_route_level     0 on the listing page, 1 for a row, 2 for a child row
// In a template preview (no dynamic page) all three are undefined, as on HubSpot.

import type { Environment, RenderContext } from '../core/environment.ts';
import type { HubDbProvider, HubDbRow, HubDbTable } from '../providers/types.ts';
import { rowView } from './hubdb.ts';

/** Which dynamic page is rendering: the page's table, and the row path from the URL ("ada", or "parent/child"). */
export interface DynamicPageConfig {
  table: string | number;
  /**
   * The row path: "ada", or "parent/child" for a child table's row; empty
   * or missing for the listing page. A list is the URL's parts, already
   * decoded (so a part may hold a "/").
   */
  path?: string | string[];
}

export interface DynamicPage {
  table: HubDbTable;
  /** The row for the URL, and the table it is in (the child table on level 2). */
  row: HubDbRow | null;
  rowTable: HubDbTable;
  level: 0 | 1 | 2;
}

/**
 * Find the table and row a dynamic page URL names. Throws with a message
 * when there isn't one (HubSpot shows a 404 page then).
 */
export function resolveDynamicPage(provider: HubDbProvider, cfg: DynamicPageConfig): DynamicPage {
  const table = provider.getTable(cfg.table);
  if (!table) throw new Error(`HubDB table "${cfg.table}" does not exist`);
  const parts = Array.isArray(cfg.path) ? cfg.path.filter(Boolean) : (cfg.path ?? '').split('/').filter(Boolean);
  if (parts.length === 0) return { table, row: null, rowTable: table, level: 0 };
  if (parts.length > 2) throw new Error(`"${parts.join('/')}" has more than two levels; dynamic pages go at most to a child table's row`);
  const row = provider.getRowByPath(table.id, parts[0]);
  if (!row) throw new Error(`no row in HubDB table "${table.name}" has the path "${parts[0]}"`);
  if (parts.length === 1) return { table, row, rowTable: table, level: 1 };
  const childId = row.hs_child_table_id;
  if (!childId) throw new Error(`row "${parts[0]}" of HubDB table "${table.name}" has no child table, so "${parts.join('/')}" isn't a page`);
  const child = provider.getTable(childId);
  if (!child) throw new Error(`row "${parts[0]}" names child table ${childId}, which does not exist`);
  const childRow = provider.getRowByPath(child.id, parts[1]);
  if (!childRow) throw new Error(`no row in child table "${child.name}" has the path "${parts[1]}"`);
  return { table, row: childRow, rowTable: child, level: 2 };
}

const resolvers = new WeakMap<Environment, (ctx: RenderContext) => DynamicPage | null>();

/** The dynamic page being rendered (its table and row), or null. Resolved once per render. */
export function currentDynamicPage(ctx: RenderContext): DynamicPage | null {
  return resolvers.get(ctx.env)?.(ctx) ?? null;
}

export function registerDynamicPage(env: Environment, provider: HubDbProvider | undefined, cfg: DynamicPageConfig | undefined): void {
  if (!cfg) return;
  // Worked out once per render, the first time a template reads one of them.
  const page = (ctx: RenderContext): DynamicPage | null => {
    if (ctx.extras.has('hubl:dynamic-page')) return ctx.extras.get('hubl:dynamic-page') as DynamicPage | null;
    let out: DynamicPage | null = null;
    if (!provider) ctx.warn('dynamic page: no HubDB data source configured');
    else {
      try { out = resolveDynamicPage(provider, cfg); } catch (e) { ctx.warn(`dynamic page: ${(e as Error).message}. HubSpot shows its 404 page here`); }
    }
    ctx.extras.set('hubl:dynamic-page', out);
    return out;
  };
  resolvers.set(env, page);
  env.addLazyGlobal('dynamic_page_hubdb_table_id', (ctx) => page(ctx)?.table.id ?? null);
  env.addLazyGlobal('dynamic_page_route_level', (ctx) => page(ctx)?.level ?? null);
  env.addLazyGlobal('dynamic_page_hubdb_row', (ctx) => {
    const p = page(ctx);
    if (!p?.row) return null;
    const tables = (id: number) => provider!.getTable(id);
    return rowView(p.row, p.rowTable, tables);
  });
}
