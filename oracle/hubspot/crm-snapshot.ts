// SPDX-License-Identifier: GPL-3.0-or-later
//
// Refreshes oracle/hubspot/crm.json from a test portal, keeping only HubSpot's
// sample records and the properties the crm_* cases read, so no real person's
// data or account ids get committed. Read-only.
//
//   node oracle/hubspot/crm-snapshot.ts -a <account>
//
// On another portal, change KEEP_IDS (and the ids in the crm_* cases).
// Records that crm-setup.ts made up (all synthetic) are kept as well.

import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { fetchCrm, hsCliApi } from '../../src/index.ts';

const KEEP_IDS: Record<string, string[]> = {
  contact: ['538462742226', '538464030430'], // the two "(Sample Contact)" contacts
  company: ['341162154729'], // HubSpot (sample company)
  deal: ['347122577097'],
};
/** Properties kept on records, and kept in full among the definitions. */
const KEEP_PROPS = new Set([
  'firstname', 'lastname', 'email', 'company', 'jobtitle', 'lifecyclestage', 'createdate', 'lastmodifieddate',
  'hs_object_id', 'name', 'domain', 'website', 'city', 'hs_lastmodifieddate', 'numberofemployees',
  'dealname', 'amount', 'closedate', 'pipeline', 'dealstage', 'annualrevenue', 'industry',
]);

/** The made-up records from crm-setup.ts. */
const SYNTHETIC: Record<string, (p: Record<string, unknown>) => boolean> = {
  contact: (p) => p.lastname === 'Hublocaltest' && /^hublocal-test\d+@example\.com$/.test(String(p.email ?? '')),
  company: (p) => p.domain === 'hublocal.test',
  deal: (p) => String(p.dealname ?? '').startsWith('hublocal-test-'),
  product: (p) => p.name === 'hublocal-test-product',
};
for (const p of ['price', 'description']) KEEP_PROPS.add(p);

const { values } = parseArgs({ options: { account: { type: 'string', short: 'a' }, products: { type: 'string' } } });
if (!values.account) throw new Error('pass -a <account> (a HubSpot CLI account for a test portal)');

// A key without the products scope can't read products. --products <file>
// takes {properties, objects}: the responses of GET /crm/v3/properties/products
// and GET /crm/v3/objects/products, fetched some other way (the HubSpot app
// signed in to the portal can).
const cli = hsCliApi(values.account);
const productFile = values.products ? JSON.parse(readFileSync(values.products, 'utf8')) as { properties: unknown; objects: unknown } : null;
const api: typeof cli = async (path) => {
  if (productFile && path.startsWith('/crm/v3/properties/products')) return productFile.properties as Awaited<ReturnType<typeof cli>>;
  // One page only: a saved paging.next would be fetched again and again.
  if (productFile && path.startsWith('/crm/v3/objects/products')) return { ...(productFile.objects as object), paging: undefined } as Awaited<ReturnType<typeof cli>>;
  // Associations from or to products need the products scope too.
  if (productFile && (/^\/crm\/v4\/objects\/products?\//.test(path) || /\/associations\/products?\b/.test(path))) return { results: [] };
  return cli(path);
};
const snap = await fetchCrm(api, [...Object.keys(KEEP_IDS), 'product'], (m) => console.error(m));
const keep = (type: string, r: { id: string | number; properties: Record<string, unknown> }) => (KEEP_IDS[type] ?? []).includes(String(r.id)) || !!SYNTHETIC[type]?.(r.properties);
for (const [type, t] of Object.entries(snap.types)) {
  t.records = (t.records ?? []).filter((r) => keep(type, r)).map((r) => ({
    id: String(r.id),
    properties: Object.fromEntries(Object.entries(r.properties).filter(([k, v]) => KEEP_PROPS.has(k) && v !== null)),
  }));
  // Every definition stays (their number decides crm_property_definitions' order),
  // but only those the cases read keep more than name, label and type.
  t.properties = (t.properties ?? []).map((d) => {
    if (!KEEP_PROPS.has(d.name)) return { name: d.name, label: d.label, type: d.type, fieldType: d.fieldType };
    const { createdUserId, updatedUserId, modificationMetadata, createdAt, updatedAt, archived, archivedAt, ...rest } = d as Record<string, unknown>;
    return rest as typeof d;
  });
}
const kept = new Set(Object.entries(snap.types).flatMap(([t, x]) => (x.records ?? []).map((r) => `${t}:${r.id}`)));
snap.associations = (snap.associations ?? []).filter((a) => kept.has(`${a.fromType}:${a.fromId}`) && kept.has(`${a.toType}:${a.toId}`));
const out = join(dirname(fileURLToPath(import.meta.url)), 'crm.json');
writeFileSync(out, JSON.stringify(snap, null, 1) + '\n');
console.error(`wrote ${out}`);
