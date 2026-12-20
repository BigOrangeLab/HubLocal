// SPDX-License-Identifier: GPL-3.0-or-later
//
// HubL's CRM query strings (crm_objects, crm_object, crm_associations), applied
// to records in memory. Checked on a HubSpot portal (the crm_* cases in
// oracle/hubspot-cases.json):
//
//   prop=value | prop__op=value   filters, combined with AND
//   order=prop | order=-prop      sorting (repeatable)
//   limit=N, offset=N             paging
//
// - Equality ignores case, except for enumerations, whose internal values must
//   match exactly ("lifecyclestage=lead", not "Lead").
// - "contains" matches whole words, in any order: "hubspot" and "hubspot.com"
//   match "bh@hubspot.com", "spot.com" doesn't.
// - A filter with an operator HubSpot's CRM search doesn't have (icontains,
//   startswith, ...) or on a property that doesn't exist is ignored, so every
//   record passes it.
// - Without an order, records come in id order. "orderBy" works as "order".
// - Values are percent-decoded, but "+" stays a plus sign.
// - Dates are compared as milliseconds since 1970: a filter with any other
//   value on a date property ("2026-08-20") matches nothing.
// - neq and nin match records with no value.

import type { CrmPropertyDefinition, CrmRecord } from './types.ts';

export const CRM_OPERATORS = ['eq', 'neq', 'lt', 'lte', 'gt', 'gte', 'in', 'nin', 'contains', 'is_null', 'not_null'] as const;
export type CrmOperator = (typeof CRM_OPERATORS)[number];

export interface CrmFilter {
  property: string;
  op: CrmOperator;
  value: string;
  /** A date filter whose value isn't milliseconds: HubSpot matches nothing. */
  never?: boolean;
}
export interface CrmOrder { property: string; desc: boolean }

export interface CrmQuery {
  filters: CrmFilter[];
  order: CrmOrder[];
  limit: number;
  offset: number;
  /** Every property a filter names (ignored filters too): HubSpot adds them to the results. */
  filterProperties: string[];
  /** Problems to tell the template author about. */
  warnings: string[];
}

export const CRM_DEFAULT_LIMIT = 10;
export const CRM_MAX_LIMIT = 100;

const OPS = new Set<string>(CRM_OPERATORS);
const NOT_OPS: Record<string, string> = {
  icontains: 'use "contains", which ignores case and matches whole words',
  startswith: 'use "contains" to match a whole word',
  ne: 'use "neq"',
  not_in: 'use "nin"',
};

/**
 * Parse a query string. `known` says whether a property exists; filters on
 * properties that don't are dropped, as on HubSpot.
 */
export function parseCrmQuery(query: string | undefined | null, known: (prop: string) => boolean, isDate: (prop: string) => boolean = () => false): CrmQuery {
  const out: CrmQuery = { filters: [], order: [], limit: CRM_DEFAULT_LIMIT, offset: 0, filterProperties: [], warnings: [] };
  if (!query) return out;
  for (const [rawKey, value] of queryPairs(String(query))) {
    const key = rawKey.trim();
    if (!key) continue;
    if (key === 'order' || key === 'orderBy') {
      for (const part of value.split(',')) {
        const p = part.trim();
        if (!p) continue;
        const desc = p.startsWith('-');
        out.order.push({ property: desc ? p.slice(1) : p, desc });
      }
      continue;
    }
    if (key === 'limit' || key === 'offset') {
      const n = Number(value);
      if (!Number.isInteger(n) || n < 0) {
        out.warnings.push(`${key}=${value} isn't a whole number, so it's ignored`);
        continue;
      }
      if (key === 'offset') out.offset = n;
      else if (n > CRM_MAX_LIMIT) {
        out.warnings.push(`limit=${n}: HubSpot returns at most ${CRM_MAX_LIMIT} records at a time; page through the rest with offset`);
        out.limit = CRM_MAX_LIMIT;
      } else out.limit = n === 0 ? CRM_DEFAULT_LIMIT : n;
      continue;
    }
    const i = key.indexOf('__');
    const property = i < 0 ? key : key.slice(0, i);
    const op = i < 0 ? 'eq' : key.slice(i + 2).toLowerCase();
    if (!out.filterProperties.includes(property)) out.filterProperties.push(property);
    if (!OPS.has(op)) {
      out.warnings.push(`"${key}": HubSpot's CRM search has no "${op}" operator and ignores this filter${NOT_OPS[op] ? `; ${NOT_OPS[op]}` : ''}`);
      continue;
    }
    if (!known(property)) {
      out.warnings.push(`"${key}": there's no "${property}" property, so HubSpot ignores this filter`);
      continue;
    }
    const filter: CrmFilter = { property, op: op as CrmOperator, value };
    if (isDate(property) && !['is_null', 'not_null', 'contains'].includes(op)) {
      const values = op === 'in' || op === 'nin' ? value.split(',').map((s) => s.trim()) : [value];
      if (!values.every((v) => /^-?\d+$/.test(v))) {
        filter.never = true;
        out.warnings.push(`"${key}=${value}": HubSpot compares dates as milliseconds since 1970 (such as 1787257243500), so this filter matches nothing`);
      }
    }
    out.filters.push(filter);
  }
  return out;
}

/** key=value pairs, percent-decoded; unlike a URL, "+" is not a space (checked on a portal). */
function queryPairs(query: string): [string, string][] {
  const dec = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
  return query.trim().replace(/^[?&]+/, '').split('&').filter(Boolean).map((part) => {
    const i = part.indexOf('=');
    return i < 0 ? [dec(part), ''] : [dec(part.slice(0, i)), dec(part.slice(i + 1))];
  });
}

const words = (s: string) => s.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Whether every word of `needle` is a word of `hay`, in any order. */
function containsWords(hay: string, needle: string): boolean {
  const h = new Set(words(hay));
  const n = words(needle);
  return n.length > 0 && n.every((w) => h.has(w));
}

/** Something comparable for a property value: a number for numbers and dates, lowercase text otherwise. */
function sortKey(v: string, def: CrmPropertyDefinition | undefined): number | string {
  const t = def?.type;
  if (t === 'number') { const n = Number(v); if (!Number.isNaN(n)) return n; }
  if (t === 'date' || t === 'datetime') {
    if (/^-?\d+$/.test(v)) return Number(v);
    const ms = Date.parse(v);
    if (!Number.isNaN(ms)) return ms;
  }
  if (/^\d+$/.test(v) && (def === undefined || t === 'number')) return Number(v);
  return t === 'enumeration' ? v : v.toLowerCase();
}

function compare(a: number | string, b: number | string): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const x = String(a);
  const y = String(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

function valueOf(r: CrmRecord, prop: string): string | null {
  if (prop === 'id' || prop === 'hs_object_id') return r.properties.hs_object_id ?? r.id;
  const v = r.properties[prop];
  return v === undefined || v === null || v === '' ? null : v;
}

function matches(r: CrmRecord, f: CrmFilter, def: CrmPropertyDefinition | undefined): boolean {
  const v = valueOf(r, f.property);
  if (f.never) return false;
  if (f.op === 'is_null') return v === null;
  if (f.op === 'not_null') return v !== null;
  if (f.op === 'contains') return v !== null && containsWords(v, f.value);
  const list = f.op === 'in' || f.op === 'nin' ? f.value.split(',').map((s) => s.trim()) : [f.value];
  const hit = (x: string) => v !== null && compare(sortKey(v, def), sortKey(x, def)) === 0;
  switch (f.op) {
    case 'eq': return hit(f.value);
    case 'neq': return !hit(f.value);
    case 'in': return list.some(hit);
    case 'nin': return !list.some(hit);
    default: {
      if (v === null) return false;
      const c = compare(sortKey(v, def), sortKey(f.value, def));
      return f.op === 'lt' ? c < 0 : f.op === 'lte' ? c <= 0 : f.op === 'gt' ? c > 0 : c >= 0;
    }
  }
}

export interface CrmPage { results: CrmRecord[]; total: number; offset: number; hasMore: boolean }

/** Filter, sort and page records (which come in id order). */
export function applyCrmQuery(records: CrmRecord[], q: CrmQuery, defs: Map<string, CrmPropertyDefinition>): CrmPage {
  let list = records.filter((r) => q.filters.every((f) => matches(r, f, defs.get(f.property))));
  if (q.order.length) {
    list = list.map((r, i) => ({ r, i })).sort((a, b) => {
      for (const o of q.order) {
        const x = valueOf(a.r, o.property);
        const y = valueOf(b.r, o.property);
        if (x === null || y === null) {
          // No value sorts as the smallest: first going up, last going down
          // (crm_sort_missing_values). Ties keep their order either way.
          if (x !== y) return (x === null ? -1 : 1) * (o.desc ? -1 : 1);
          continue;
        }
        const def = defs.get(o.property);
        const c = compare(sortKey(x, def), sortKey(y, def));
        if (c) return o.desc ? -c : c;
      }
      return a.i - b.i;
    }).map((x) => x.r);
  }
  const results = list.slice(q.offset, q.offset + q.limit);
  const end = q.offset + results.length;
  return { results, total: list.length, offset: end, hasMore: end < list.length };
}
