// SPDX-License-Identifier: GPL-3.0-or-later
//
// Creates made-up CRM records on a TEST portal for the unverified CRM details
// (#35): 12 contacts with last name "Hublocaltest" (at example.com: HubSpot
// rejects .test addresses) (some without a job title,
// for sorting), a company on the hublocal.test domain, deals named
// "hublocal-test-*" with amounts that have cents, and a product. Nothing is a
// real person. Running it again creates nothing that already exists.
//
//   HUBSPOT_ACCESS_TOKEN=<test portal key> node oracle/hubspot/crm-setup.ts
//
// The key needs crm.objects.contacts.write, crm.objects.companies.write,
// crm.objects.deals.write and e-commerce (products). Afterwards: run
// crm-snapshot.ts (which keeps these records), then move the cases in
// pending-crm-cases.json into oracle/hubspot-cases.json and re-render.

const token = process.env.HUBSPOT_ACCESS_TOKEN;
if (!token) throw new Error('set HUBSPOT_ACCESS_TOKEN to a key for the TEST portal, with CRM write scopes');

type Obj = Record<string, unknown>;
async function api(method: string, path: string, body?: unknown): Promise<Obj> {
  const res = await fetch(`https://api.hubapi.com${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) as Obj : {};
}

/** Ids of records whose property equals value. */
async function find(type: string, prop: string, value: string): Promise<Map<string, Obj>> {
  const out = new Map<string, Obj>();
  const r = await api('POST', `/crm/v3/objects/${type}/search`, { filterGroups: [{ filters: [{ propertyName: prop, operator: 'EQ', value }] }], properties: [prop, 'firstname', 'dealname', 'name'], limit: 100 });
  for (const x of (r.results ?? []) as Obj[]) out.set(String(x.id), (x.properties ?? {}) as Obj);
  return out;
}

async function ensure(type: string, key: string, records: Obj[], match: (existing: Obj, want: Obj) => boolean, prop: string, value: string): Promise<string[]> {
  const have = await find(type, prop, value);
  const missing = records.filter((want) => ![...have.values()].some((e) => match(e, want)));
  if (missing.length) {
    const r = await api('POST', `/crm/v3/objects/${type}/batch/create`, { inputs: missing.map((properties) => ({ properties })) });
    for (const x of (r.results ?? []) as Obj[]) have.set(String(x.id), (x.properties ?? {}) as Obj);
  }
  console.error(`${type}: ${missing.length} created, ${records.length - missing.length} already there (${key})`);
  return [...have.keys()];
}

const contacts = Array.from({ length: 12 }, (_, i) => {
  const n = String(i + 1).padStart(2, '0');
  return { firstname: `Test${n}`, lastname: 'Hublocaltest', email: `hublocal-test${n}@example.com`, ...(i % 3 === 0 ? {} : { jobtitle: `Role ${String.fromCharCode(65 + (i % 5))}` }) };
});
const contactIds = await ensure('contacts', 'lastname=Hublocaltest', contacts, (e, w) => e.firstname === w.firstname, 'lastname', 'Hublocaltest');

const [companyId] = await ensure('companies', 'domain=hublocal.test', [{ name: 'HubLocal Test Co', domain: 'hublocal.test' }], (e) => e.name === 'HubLocal Test Co', 'domain', 'hublocal.test');

const deals = [['a', '1234.5'], ['b', '1000'], ['c', '0.99'], ['d', '1234.567'], ['e', '0']].map(([k, amount]) => ({ dealname: `hublocal-test-${k}`, amount, pipeline: 'default', dealstage: 'appointmentscheduled' }));
const dealIds: string[] = [];
for (const d of deals) dealIds.push(...await ensure('deals', d.dealname, [d], (e, w) => e.dealname === w.dealname, 'dealname', d.dealname));

await ensure('products', 'name=hublocal-test-product', [{ name: 'hublocal-test-product', price: '9.5', description: 'A made-up product for HubLocal tests' }], (e) => e.name === 'hublocal-test-product', 'name', 'hublocal-test-product');

// Default associations: every test contact and deal to the test company.
for (const [type, ids] of [['contact', contactIds], ['deal', dealIds]] as const) {
  for (const id of ids) await api('PUT', `/crm/v4/objects/${type}/${id}/associations/default/company/${companyId}`);
}
console.error('done; now run oracle/hubspot/crm-snapshot.ts');
