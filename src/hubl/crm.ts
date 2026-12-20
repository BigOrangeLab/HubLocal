// SPDX-License-Identifier: GPL-3.0-or-later
//
// HubL's CRM functions, backed by a CrmProvider:
//   crm_object(type, id_or_query, properties, formatting)       one record, or {}
//   crm_objects(type, query, properties, formatting)            {has_more, offset, total, results}
//   crm_associations(id, category, type_id, query, properties, formatting)
//   crm_property_definition(type, name)                          a property's definition
//   crm_property_definitions(type, names)                        a list of them
//
// What a record looks like was checked on a HubSpot portal (the crm_* cases in
// oracle/hubspot-cases.json):
// - Its keys are the properties asked for (or the type's defaults), plus any a
//   query filters on, plus "id" (a number), in Java HashMap order. Unset
//   properties are left out.
// - With formatting on (the default), dates print as a
//   US short date in the portal's time zone ("8/20/26"), enumeration values as their labels ("Lead"), and
//   currency amounts with the currency symbol ("$0"). Without it, dates are
//   milliseconds since 1970 and enumerations their internal values.

import type { Environment, RenderContext } from '../core/environment.ts';
import type { CrmPropertyDefinition, CrmProvider, CrmRecord } from '../providers/types.ts';
import { hashSetOrder, isNum, isTruthy, splitKwargs, toStr } from '../core/runtime.ts';
import { formatStyled } from '../core/dates.ts';
import { applyCrmQuery, parseCrmQuery, type CrmPage, type CrmQuery } from '../providers/crm-query.ts';
import { compareIds, crmType } from '../providers/crm-sqlite.ts';

/** HubSpot's standard object types, which exist even with no records. */
const STANDARD = ['contact', 'company', 'deal', 'ticket', 'product', 'line_item', 'quote', 'marketing_event'];

/** What a record shows when no properties are asked for (checked on a portal). */
const DEFAULT_PROPERTIES: Record<string, string[]> = {
  contact: ['firstname', 'lastname', 'email', 'createdate'],
  company: ['name', 'domain', 'website', 'createdate'],
  deal: ['dealname', 'amount', 'closedate', 'pipeline', 'dealstage', 'createdate'],
  product: ['name', 'price', 'description', 'createdate'], // crm_product_defaults
};

const PLURALS: Record<string, string> = { contacts: 'contact', companies: 'company', deals: 'deal', tickets: 'ticket', products: 'product' };

interface Ctx { p: CrmProvider; ctx: RenderContext; fn: string; tz: string }

function knownType(c: Ctx, raw: unknown): string | null {
  const t = crmType(toStr(raw));
  if (STANDARD.includes(t) || c.p.types().includes(t)) return t;
  const hint = PLURALS[t] ? `; use the singular, "${PLURALS[t]}"` : /^\d+-\d+$/.test(t) ? '; use the type\'s name, such as "company", not its id' : '';
  c.ctx.warn(`${c.fn}: there's no CRM object type "${toStr(raw)}", so HubSpot returns nothing${hint}`);
  return null;
}

function definitions(c: Ctx, type: string): Map<string, CrmPropertyDefinition> {
  return new Map(c.p.properties(type).map((d) => [d.name, d]));
}

function propertyList(raw: unknown): string[] {
  if (raw === undefined || raw === null) return [];
  return toStr(raw).split(',').map((s) => s.trim()).filter(Boolean);
}

// CRM values are formatted as US English whatever the page's language: a
// portal set to Serbian still printed "8/20/26" and "$0" (crm_object_defaults).
// It may follow an account setting; HubLocal doesn't model that.
const CRM_LOCALE = 'en-US';

function toMs(v: string): number | null {
  if (/^-?\d+$/.test(v)) return Number(v);
  const ms = Date.parse(v);
  return Number.isNaN(ms) ? null : ms;
}

function formatValue(c: Ctx, v: string, def: CrmPropertyDefinition | undefined, formatting: boolean): string {
  if (!def) return v;
  if (def.type === 'date' || def.type === 'datetime') {
    const ms = toMs(v);
    if (ms === null) return v;
    return formatting ? formatStyled(new Date(ms), 'date', 'short', c.tz, CRM_LOCALE) : String(ms);
  }
  if (!formatting) return v;
  if (def.type === 'enumeration' && def.options?.length) {
    return v.split(';').map((x) => def.options!.find((o) => o.value === x)?.label ?? x).join(';');
  }
  if (def.type === 'number' && def.showCurrencySymbol) {
    const n = Number(v);
    if (Number.isNaN(n)) return v;
    try {
      // A whole amount prints bare ("$0", seen on a portal); a fraction with
      // cents ("$1,234.50", a guess until #35 checks one).
      const cents = Number.isInteger(n) ? 0 : 2;
      return new Intl.NumberFormat(CRM_LOCALE, { style: 'currency', currency: c.ctx.env.options.currency || 'USD', minimumFractionDigits: cents, maximumFractionDigits: 2 }).format(n).replace(/ /g, ' ');
    } catch { return v; }
  }
  return v;
}

function recordView(c: Ctx, r: CrmRecord, props: string[], defs: Map<string, CrmPropertyDefinition>, formatting: boolean): Record<string, unknown> {
  const values = new Map<string, unknown>();
  for (const p of props) {
    const v = r.properties[p];
    if (v === undefined || v === null || v === '') continue;
    values.set(p, formatValue(c, v, defs.get(p), formatting));
  }
  values.set('id', /^\d+$/.test(r.id) && Number.isSafeInteger(Number(r.id)) ? Number(r.id) : r.id);
  const out: Record<string, unknown> = {};
  // Keys that share a HashMap bucket came out alphabetically on HubSpot
  // (firstname before website, whichever was asked for first).
  for (const k of hashSetOrder([...values.keys()].sort())) out[k] = values.get(k);
  return out;
}

function propsFor(type: string, raw: unknown, q: CrmQuery | null, records: () => CrmRecord[]): string[] {
  let props = propertyList(raw);
  if (!props.length) props = DEFAULT_PROPERTIES[type] ?? [...new Set(records().flatMap((r) => Object.keys(r.properties)))];
  return [...new Set([...props, ...(q?.filterProperties ?? [])])];
}

function query(c: Ctx, type: string, raw: unknown, defs: Map<string, CrmPropertyDefinition>, records: () => CrmRecord[]): CrmQuery {
  const known = (p: string) => p === 'id' || p === 'hs_object_id' || defs.has(p) || records().some((r) => p in r.properties);
  const isDate = (p: string) => ['date', 'datetime'].includes(defs.get(p)?.type ?? '');
  const q = parseCrmQuery(raw === undefined || raw === null ? '' : toStr(raw), known, isDate);
  for (const w of q.warnings) c.ctx.warn(`${c.fn}: ${w}`);
  return q;
}

function pageView(c: Ctx, page: CrmPage, props: string[], defs: Map<string, CrmPropertyDefinition>, formatting: boolean) {
  return {
    has_more: page.hasMore,
    offset: page.offset,
    total: page.total,
    results: page.results.map((r) => recordView(c, r, props, defs, formatting)),
  };
}

const formattingArg = (v: unknown) => v === undefined || isTruthy(v);

export interface CrmOptions {
  /** The portal's time zone, which formatted dates are shown in. Default "UTC". */
  timeZone?: string;
}

export function registerCrm(env: Environment, provider: CrmProvider | undefined, opts: CrmOptions = {}): void {
  const tz = opts.timeZone ?? 'UTC';
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); } catch {
    throw new Error(`timeZone "${tz}" isn't a time zone; use an IANA id such as "America/New_York"`);
  }
  const guard = <T>(ctx: RenderContext, fn: string, fallback: T, run: (c: Ctx) => T): T => {
    if (!provider) { ctx.warn(`${fn}: no CRM data source configured; load records with "hublocal crm import" or "hublocal crm pull"`); return fallback; }
    return run({ p: provider, ctx, fn, tz });
  };

  env.addGlobal('crm_object', function (this: RenderContext, ...raw: unknown[]) {
    const { args } = splitKwargs(raw);
    return guard(this, 'crm_object', null as unknown, (c) => {
      const type = knownType(c, args[0]);
      if (!type) return null;
      const defs = definitions(c, type);
      let cache: CrmRecord[] | null = null;
      const records = () => (cache ??= c.p.listRecords(type));
      const arg = args[1];
      // A whole number is an id, even as a float (341162154729.0 works on HubSpot).
      const numeric = typeof arg === 'number' || isNum(arg);
      // A number that isn't a whole, non-negative id can't match a record (HubLocal's guess; not checked on a portal).
      if (numeric && !(Number.isInteger(Number(arg)) && Number(arg) >= 0)) {
        c.ctx.warn(`crm_object: ${toStr(arg)} isn't a record id; ids are whole numbers`);
        return {};
      }
      const key = numeric ? String(BigInt(Math.round(Number(arg)))) : toStr(arg ?? '').trim();
      if (!key) {
        c.ctx.warn('crm_object needs an id or a query; HubSpot returns nothing without one');
        return null;
      }
      let q: CrmQuery | null = null;
      let rec: CrmRecord | null;
      if (/^\d+$/.test(key)) rec = c.p.getRecord(type, key);
      else {
        q = query(c, type, key, defs, records);
        rec = applyCrmQuery(records(), { ...q, offset: 0, limit: 1 }, defs).results[0] ?? null;
      }
      if (!rec) {
        c.ctx.warn(`crm_object: no ${type} ${q ? `matches "${key}"` : `with id ${key}`}; HubSpot returns an empty object ({}), which is false in an if`);
        return {};
      }
      return recordView(c, rec, propsFor(type, args[2], q, records), defs, formattingArg(args[3]));
    });
  });

  env.addGlobal('crm_objects', function (this: RenderContext, ...raw: unknown[]) {
    const { args } = splitKwargs(raw);
    return guard(this, 'crm_objects', null as unknown, (c) => {
      const type = knownType(c, args[0]);
      if (!type) return null;
      const defs = definitions(c, type);
      const records = c.p.listRecords(type);
      const q = query(c, type, args[1], defs, () => records);
      return pageView(c, applyCrmQuery(records, q, defs), propsFor(type, args[2], q, () => records), defs, formattingArg(args[3]));
    });
  });

  env.addGlobal('crm_associations', function (this: RenderContext, ...raw: unknown[]) {
    const { args } = splitKwargs(raw);
    return guard(this, 'crm_associations', null as unknown, (c) => {
      const id = toStr(args[0] ?? '').trim();
      const category = toStr(args[1] ?? '');
      const typeId = Number(toStr(args[2] ?? ''));
      if (!['HUBSPOT_DEFINED', 'USER_DEFINED', 'INTEGRATOR_DEFINED'].includes(category)) {
        c.ctx.warn(`crm_associations: the category is "HUBSPOT_DEFINED" for HubSpot's own association types, or "USER_DEFINED" for labels you made; got "${category}"`);
      }
      if (!Number.isInteger(typeId) || !c.p.hasAssociationType(typeId, category)) {
        c.ctx.warn(`crm_associations: no ${category} association type ${toStr(args[2] ?? '')} in the CRM data, so HubSpot returns nothing. Type ids are numbers, such as 280 for a company's contacts (list them with GET /crm/v4/associations/{from}/{to}/labels), and the category must match exactly`);
        return null;
      }
      const links = c.p.associations(id, typeId, category);
      const toType = links[0]?.toType;
      if (!toType) return { has_more: false, offset: 0, total: 0, results: [] };
      const records = links.map((l) => c.p.getRecord(l.toType, l.toId)).filter((r): r is CrmRecord => r !== null).sort(compareIds);
      const defs = definitions(c, toType);
      const q = query(c, toType, args[3], defs, () => records);
      return pageView(c, applyCrmQuery(records, q, defs), propsFor(toType, args[4], q, () => records), defs, formattingArg(args[5]));
    });
  });

  env.addGlobal('crm_property_definition', function (this: RenderContext, ...raw: unknown[]) {
    const { args } = splitKwargs(raw);
    return guard(this, 'crm_property_definition', null as unknown, (c) => {
      const type = knownType(c, args[0]);
      if (!type) return null;
      const name = toStr(args[1] ?? '');
      const d = c.p.properties(type).find((x) => x.name === name);
      if (!d) c.ctx.warn(`crm_property_definition: ${type} has no property "${name}" (property names are the internal names, such as "firstname")`);
      return d ? { ...d } : null;
    });
  });

  env.addGlobal('crm_property_definitions', function (this: RenderContext, ...raw: unknown[]) {
    const { args } = splitKwargs(raw);
    return guard(this, 'crm_property_definitions', [] as unknown[], (c) => {
      const type = knownType(c, args[0]);
      if (!type) return [];
      const all = c.p.properties(type);
      const byName = new Map(all.map((d) => [d.name, d]));
      const names = propertyList(args[1]);
      // HubSpot keeps the definitions in a HashMap, and lists them in its order.
      const wanted = new Set(names);
      const order = hashSetOrder(all.filter((d) => !names.length || wanted.has(d.name)).map((d) => d.name), all.length);
      return order.map((n) => ({ ...byName.get(n)! }));
    });
  });
}
