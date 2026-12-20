// SPDX-License-Identifier: GPL-3.0-or-later
//
// CRM functions over the SQLite store. The behaviour follows the crm_* cases
// in oracle/hubspot-cases.json; these tests cover the same rules on made-up
// records, plus what the portal couldn't show.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { createHublEnvironment, SqliteCrm, importCrmJson, parseCrmQuery } from '../src/index.ts';

const defs = {
  contact: [
    { name: 'firstname', label: 'First Name', type: 'string', fieldType: 'text' },
    { name: 'lastname', label: 'Last Name', type: 'string', fieldType: 'text' },
    { name: 'email', label: 'Email', type: 'string', fieldType: 'text' },
    { name: 'createdate', label: 'Create Date', type: 'datetime', fieldType: 'date' },
    { name: 'lifecyclestage', label: 'Lifecycle Stage', type: 'enumeration', fieldType: 'radio', options: [{ label: 'Lead', value: 'lead' }, { label: 'Customer', value: 'customer' }] },
    { name: 'age', label: 'Age', type: 'number', fieldType: 'number' },
  ],
  company: [
    { name: 'name', label: 'Name', type: 'string', fieldType: 'text' },
    { name: 'domain', label: 'Domain', type: 'string', fieldType: 'text' },
  ],
  deal: [
    { name: 'dealname', label: 'Deal Name', type: 'string', fieldType: 'text' },
    { name: 'amount', label: 'Amount', type: 'number', fieldType: 'number', showCurrencySymbol: true },
  ],
};

const snapshot = {
  types: {
    contact: {
      properties: defs.contact,
      records: [
        { id: '30', properties: { firstname: 'Cara', lastname: 'Zed', email: 'cara@acme.test', createdate: '2026-03-01T10:00:00Z', lifecyclestage: 'customer', age: '41' } },
        { id: '10', properties: { firstname: 'Abe', lastname: 'Young (Test Contact)', email: 'abe@acme.test', createdate: '2026-01-15T10:00:00Z', lifecyclestage: 'lead', age: '9' } },
        { id: '20', properties: { firstname: 'bea', lastname: 'Xu', email: 'bea@other.test', createdate: '2026-02-01T10:00:00Z', lifecyclestage: 'lead', age: null } },
      ],
    },
    company: { properties: defs.company, records: [{ id: '5', properties: { name: 'Acme', domain: 'acme.test' } }] },
    deal: { properties: defs.deal, records: [{ id: '7', properties: { dealname: 'Big', amount: '1234.5' } }] },
  },
  associations: [
    { fromType: 'company', fromId: '5', toType: 'contact', toId: '30', typeId: 280 },
    { fromType: 'company', fromId: '5', toType: 'contact', toId: '10', typeId: 280 },
    { fromType: 'contact', fromId: '10', toType: 'company', toId: '5', typeId: 1 },
  ],
};

const crm = new SqliteCrm(':memory:');
importCrmJson(crm, snapshot);
const env = createHublEnvironment({ providers: { crm } });
const run = (tpl: string) => env.fromString(tpl).renderWithDetails({});
const out = (tpl: string) => run(tpl).output;

describe('crm_object', () => {
  test('gives the properties asked for, plus id, in Java HashMap order', () => {
    assert.equal(out('{{ crm_object("contact", 10, "firstname,email") }}'), '{firstname=Abe, id=10, email=abe@acme.test}');
  });
  test('the id is a number; a string id and spaces in the list work', () => {
    assert.equal(out('{% set c = crm_object("contact", "10", "firstname, email") %}{{ c.id is number }}|{{ c.email }}'), 'true|abe@acme.test');
  });
  test('formats dates, enumerations and currency, unless formatting is false', () => {
    assert.equal(out('{{ crm_object("contact", 10, "createdate,lifecyclestage") }}'), '{createdate=1/15/26, id=10, lifecyclestage=Lead}');
    assert.equal(out('{{ crm_object("contact", 10, "createdate,lifecyclestage", false) }}'), `{createdate=${Date.parse('2026-01-15T10:00:00Z')}, id=10, lifecyclestage=lead}`);
    assert.equal(out('{{ crm_object("deal", 7, "amount").amount }}'), '$1,234.50');
  });
  test('a query finds the first match, and the properties it filters on are added', () => {
    assert.equal(out('{{ crm_object("contact", "lifecyclestage=lead", "firstname") }}'), '{firstname=Abe, id=10, lifecyclestage=Lead}');
  });
  test('the type\'s default properties when none are given', () => {
    assert.equal(out('{{ crm_object("contact", 30) }}'), '{firstname=Cara, createdate=3/1/26, id=30, email=cara@acme.test, lastname=Zed}');
  });
  test('an empty id gives nothing, with a warning; a whole float is an id', () => {
    const r = run('[{{ crm_object("contact", "") }}][{{ crm_object("contact") }}][{{ crm_object("contact", 10.0, "firstname").firstname }}]');
    assert.equal(r.output, '[][][Abe]');
    assert.equal(r.warnings.length, 2);
  });
  test('a negative id gives an empty object; a bad time zone is an error', () => {
    assert.equal(out('{{ crm_object("contact", -1, "firstname") }}'), '{}');
    assert.throws(() => createHublEnvironment({ providers: { crm }, timeZone: 'Mars/Olympus' }), /isn't a time zone/);
  });
  test('keys in the same HashMap bucket come out alphabetically', () => {
    const s = new SqliteCrm(':memory:');
    s.putRecords('contact', [{ id: 1, properties: { firstname: 'A', website: 'w' } }]);
    const e = createHublEnvironment({ providers: { crm: s } });
    for (const p of ['website,firstname', 'firstname,website']) {
      assert.equal(e.fromString(`{{ crm_object("contact", 1, "${p}") }}`).render({}), '{firstname=A, website=w, id=1}');
    }
  });
  test('dates are shown in the time zone given', () => {
    const e = createHublEnvironment({ providers: { crm }, timeZone: 'America/New_York' });
    assert.equal(e.fromString('{{ crm_object("contact", 10, "createdate").createdate }}|{{ crm_object("contact", 30, "createdate").createdate }}').render({}), '1/15/26|3/1/26');
    const s = new SqliteCrm(':memory:');
    importCrmJson(s, { types: { contact: { properties: defs.contact, records: [{ id: 1, properties: { createdate: '2026-08-21T03:46:00Z' } }] } } });
    assert.equal(createHublEnvironment({ providers: { crm: s }, timeZone: 'America/New_York' }).fromString('{{ crm_object("contact", 1, "createdate").createdate }}').render({}), '8/20/26');
    assert.equal(createHublEnvironment({ providers: { crm: s } }).fromString('{{ crm_object("contact", 1, "createdate").createdate }}').render({}), '8/21/26');
  });
  test('unset properties are left out', () => {
    assert.equal(out('{{ crm_object("contact", 20, "firstname,age") }}'), '{firstname=bea, id=20}');
  });
  test('no match gives an empty object, which is false, with a warning', () => {
    const r = run('{{ crm_object("contact", 99) }}|{% if crm_object("contact", "email=x@y.z") %}T{% else %}F{% endif %}');
    assert.equal(r.output, '{}|F');
    assert.equal(r.warnings.length, 2);
  });
  test('an unknown type gives nothing, with a hint for plurals; case doesn\'t matter', () => {
    const r = run('[{{ crm_object("contacts", 10) }}][{{ crm_object("CONTACT", 10, "firstname").firstname }}][{{ crm_objects("widget") }}]');
    assert.equal(r.output, '[][Abe][]');
    assert.match(r.warnings[0].message, /use the singular, "contact"/);
  });
  test('standard types with no records exist', () => {
    const r = run('{{ crm_objects("ticket") }}');
    assert.equal(r.output, '{has_more=false, offset=0, total=0, results=[]}');
    assert.equal(r.warnings.length, 0);
  });
});

describe('crm_objects queries', () => {
  const firstnames = (q: string) => out(`{% for c in crm_objects("contact", "${q}", "firstname").results %}{{ c.firstname }},{% endfor %}`);
  test('id order by default; total, offset and has_more', () => {
    assert.equal(out('{{ crm_objects("contact", "limit=2", "firstname") }}'),
      '{has_more=true, offset=2, total=3, results=[{firstname=Abe, id=10}, {firstname=bea, id=20}]}');
    assert.equal(out('{{ crm_objects("contact", "limit=2&offset=2", "firstname").offset }}'), '3');
  });
  test('equality ignores case, except for enumeration values', () => {
    assert.equal(firstnames('firstname=BEA'), 'bea,');
    assert.equal(firstnames('lifecyclestage=lead'), 'Abe,bea,');
    assert.equal(firstnames('lifecyclestage=Lead'), '');
  });
  test('contains matches whole words, in any order', () => {
    assert.equal(firstnames('email__contains=acme'), 'Abe,Cara,');
    assert.equal(firstnames('email__contains=cme.test'), '');
    assert.equal(firstnames('lastname__contains=contact test'), 'Abe,');
  });
  test('neq, in, nin, comparisons and null tests', () => {
    assert.equal(firstnames('firstname__neq=abe'), 'bea,Cara,');
    assert.equal(firstnames('firstname__in=Abe,Cara'), 'Abe,Cara,');
    assert.equal(firstnames('firstname__nin=Abe,Cara'), 'bea,');
    assert.equal(firstnames('age__gt=10'), 'Cara,');
    assert.equal(firstnames(`createdate__lt=${Date.parse('2026-02-01T00:00:00Z')}`), 'Abe,');
    assert.equal(firstnames('age__is_null='), 'bea,');
    assert.equal(firstnames('age__not_null='), 'Abe,Cara,');
  });
  test('a date filter that isn\'t milliseconds matches nothing, with a warning', () => {
    const r = run('{{ crm_objects("contact", "createdate__gte=2026-01-01").total }}');
    assert.equal(r.output, '0');
    assert.match(r.warnings[0].message, /milliseconds/);
  });
  test('values are percent-decoded, but + stays a plus sign; orderBy works as order', () => {
    assert.equal(firstnames('lastname=Young%20(Test%20Contact)'), 'Abe,');
    assert.equal(firstnames('lastname=Young+(Test+Contact)'), '');
    assert.equal(firstnames('orderBy=-firstname&limit=1'), 'Cara,');
  });
  test('neq and nin match records with no value', () => {
    assert.equal(firstnames('age__neq=9'), 'bea,Cara,');
    assert.equal(firstnames('age__nin=9,41'), 'bea,');
  });
  test('order, descending and by several properties; numbers sort as numbers', () => {
    assert.equal(firstnames('order=-firstname'), 'Cara,bea,Abe,');
    assert.equal(firstnames('order=lifecyclestage&order=-firstname'), 'Cara,bea,Abe,');
    // No value sorts as the smallest: first going up, last going down (crm_sort_missing_values).
    assert.equal(firstnames('order=age'), 'bea,Abe,Cara,');
    assert.equal(firstnames('order=-age'), 'Cara,Abe,bea,');
  });
  test('filters HubSpot ignores still add their property, with a warning', () => {
    const r = run('{{ crm_objects("contact", "lastname__icontains=zzz&limit=1", "firstname") }}|{{ crm_objects("contact", "nosuch=1").total }}');
    assert.equal(r.output, '{has_more=true, offset=1, total=3, results=[{firstname=Abe, id=10, lastname=Young (Test Contact)}]}|3');
    assert.match(r.warnings[0].message, /no "icontains" operator/);
    assert.match(r.warnings[1].message, /no "nosuch" property/);
  });
  test('limit defaults to 10, 0 means the default, and the most is 100', () => {
    assert.equal(parseCrmQuery('', () => true).limit, 10);
    assert.equal(parseCrmQuery('limit=0', () => true).limit, 10);
    const q = parseCrmQuery('limit=500', () => true);
    assert.equal(q.limit, 100);
    assert.equal(q.warnings.length, 1);
  });
});

describe('crm_associations', () => {
  test('the records an id is associated with through a type id', () => {
    assert.equal(out('{{ crm_associations(5, "HUBSPOT_DEFINED", 280, "", "firstname") }}'),
      '{has_more=false, offset=2, total=2, results=[{firstname=Abe, id=10}, {firstname=Cara, id=30}]}');
    assert.equal(out('{{ crm_associations(10, "HUBSPOT_DEFINED", 1, "", "name").results[0].name }}'), 'Acme');
  });
  test('the category must match exactly', () => {
    const r = run('[{{ crm_associations(5, "USER_DEFINED", 280) }}][{{ crm_associations(5, "hubspot_defined", 280) }}]');
    assert.equal(r.output, '[][]');
  });
  test('an id with no associations doesn\'t warn about the query', () => {
    const r = run('{{ crm_associations(99, "HUBSPOT_DEFINED", 280, "firstname=Abe").total }}');
    assert.equal(r.output, '0');
    assert.equal(r.warnings.length, 0);
  });
  test('queries apply to the associated records', () => {
    assert.equal(out('{% for c in crm_associations(5, "HUBSPOT_DEFINED", 280, "order=-firstname").results %}{{ c.firstname }},{% endfor %}'), 'Cara,Abe,');
  });
  test('an id with none gives an empty result; an unknown type id gives nothing', () => {
    assert.equal(out('{{ crm_associations(99, "HUBSPOT_DEFINED", 280) }}'), '{has_more=false, offset=0, total=0, results=[]}');
    const r = run('[{{ crm_associations(5, "HUBSPOT_DEFINED", 999) }}]');
    assert.equal(r.output, '[]');
    assert.equal(r.warnings.length, 1);
  });
});

describe('crm_property_definition(s)', () => {
  test('one definition, as stored', () => {
    assert.equal(out('{% set d = crm_property_definition("contact", "lifecyclestage") %}{{ d.label }}|{{ d.type }}|{{ d.options|map(attribute="label")|join(",") }}'), 'Lifecycle Stage|enumeration|Lead,Customer');
  });
  test('a list in HashMap order; a missing one gives nothing', () => {
    assert.equal(out('{% for d in crm_property_definitions("contact", "lastname,firstname,email") %}{{ d.name }},{% endfor %}'), 'firstname,email,lastname,');
    assert.equal(out('{{ crm_property_definitions("contact")|length }}'), '6');
    const r = run('[{{ crm_property_definition("contact", "nosuch") }}]');
    assert.equal(r.output, '[]');
    assert.equal(r.warnings.length, 1);
  });
});

describe('the store', () => {
  test('without a provider, the functions warn', () => {
    const r = createHublEnvironment().fromString('[{{ crm_object("contact", 1) }}]').renderWithDetails({});
    assert.equal(r.output, '[]');
    assert.match(r.warnings[0].message, /no CRM data source/);
  });
  test('a database with no CRM tables reads as empty', () => {
    const db = new DatabaseSync(':memory:');
    const ro = new SqliteCrm(db, { readOnly: true });
    assert.deepEqual(ro.types(), []);
    assert.equal(ro.getRecord('contact', '1'), null);
  });
  test('import checks the shape, and replace clears a type first', () => {
    const s = new SqliteCrm(':memory:');
    assert.throws(() => importCrmJson(s, { contact: [] }), /needs a "types" object/);
    assert.throws(() => importCrmJson(s, { types: { contact: { records: [{ properties: {} }] } } }), /has no "id"/);
    importCrmJson(s, { types: { contact: { results: [{ id: 1, properties: { firstname: 'A' } }, { id: 2, properties: {} }] } } });
    importCrmJson(s, { types: { contact: { records: [{ id: 3, properties: {} }] } } }, { replace: true });
    assert.deepEqual(s.listRecords('contact').map((r) => r.id), ['3']);
    assert.equal(s.getRecord('contact', '3')!.properties.hs_object_id, '3');
  });
  test('replacing some types keeps associations with the others', () => {
    const s = new SqliteCrm(':memory:');
    importCrmJson(s, snapshot);
    importCrmJson(s, { types: { contact: snapshot.types.contact } }, { replace: true });
    assert.equal(s.associations('5', 280).length, 2);
    importCrmJson(s, { types: { contact: snapshot.types.contact, company: snapshot.types.company } }, { replace: true });
    assert.equal(s.associations('5', 280).length, 0);
  });
  test('ids sort as numbers', () => {
    const s = new SqliteCrm(':memory:');
    s.putRecords('contact', [{ id: '100', properties: {} }, { id: '9', properties: {} }]);
    assert.deepEqual(s.listRecords('contact').map((r) => r.id), ['9', '100']);
  });
});
