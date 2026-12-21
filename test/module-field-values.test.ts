// SPDX-License-Identifier: GPL-3.0-or-later
//
// Module field values HubSpot fills in from elsewhere: a hubdbrow value's
// table_id (from the field's table_name_or_id), and the href of a link to a
// page (url.type CONTENT, from the page store). Both follow what a published
// page showed; the ids, tables and pages here are made up.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHublEnvironment, MemoryLoader, SqliteContent, SqliteHubDb, importContentJson } from '../src/index.ts';

const PAGE = 'theme/templates/page.html';

describe('hubdbrow values', () => {
  const rowFields = [
    { name: 'team', type: 'group', occurrence: { min: 0, max: 10, default: 1 }, default: [{ member: { id: 1234567 } }, { member: { id: 2345678, table_id: 'other' } }], children: [
      { name: 'member', type: 'hubdbrow', table_name_or_id: '7654321', default: { id: null } },
    ] },
    { name: 'one', type: 'hubdbrow', table_name_or_id: 'people', default: { id: null } },
    { name: 'nodefault', type: 'group', children: [{ name: 'row', type: 'hubdbrow', table_name_or_id: 'people' }] },
    { name: 'notable', type: 'hubdbrow', default: { id: 5 } },
  ];
  const env = createHublEnvironment({ loader: new MemoryLoader({
    'theme/modules/rows.module/module.html': '{{ module|tojson }}',
    'theme/modules/rows.module/fields.json': JSON.stringify(rowFields),
    'theme/modules/lookup.module/module.html': '{% for item in module.team %}[{{ item.member.table_id }}:{{ item.member.id }}]{% endfor %}',
    'theme/modules/lookup.module/fields.json': JSON.stringify(rowFields),
  }) });
  const rows = (args = '') => JSON.parse(env.fromString(`{% module "m" path="../modules/rows" no_wrapper="true" ${args} %}`, PAGE).render()) as Record<string, any>;

  test('defaults get the field\'s table as table_id, in a repeater group too', () => {
    const v = rows();
    // No HubDB here, so the rows' columns are empty (as a portal printed them for a row that isn't there).
    assert.deepEqual(v.team, [{ member: { id: 1234567, table_id: '7654321', columns: {} } }, { member: { id: 2345678, table_id: 'other', columns: {} } }]);
    // No row picked: none, as a portal printed it (module_hubdbrow_table_id).
    assert.equal(v.one, null);
    assert.deepEqual(v.notable, { id: 5 }); // no table_name_or_id: nothing to add
  });
  test('tag arguments get it too: a dict, repeater items, a child of a group without a default', () => {
    const v = rows('one=\'{"id": 42}\' team=\'[{"member": {"id": 43}}]\' nodefault=\'{"row": {"id": 44}}\'');
    assert.deepEqual(v.one, { id: 42, table_id: 'people', columns: {} });
    assert.deepEqual(v.team, [{ member: { id: 43, table_id: '7654321', columns: {} } }]);
    assert.deepEqual(v.nodefault, { row: { id: 44, table_id: 'people', columns: {} } });
    // An empty table_id counts as none.
    assert.deepEqual(rows('one=\'{"id": 45, "table_id": ""}\'').one, { id: 45, table_id: 'people', columns: {} });
  });
  test('a value without an id but with columns of its own is kept', () => {
    assert.deepEqual(rows('one=\'{"columns": {"name": "A"}}\'').one, { columns: { name: 'A' }, table_id: 'people' });
  });
  test('module.html can read table_id beside id', () => {
    assert.equal(env.fromString('{% module "m" path="../modules/lookup" no_wrapper="true" %}', PAGE).render(), '[7654321:1234567][other:2345678]');
  });
});

describe('links to pages (url.type CONTENT)', () => {
  const content = { url: { type: 'CONTENT', content_id: 1234567 } };
  const linkFields = [
    { name: 'cta', type: 'link', default: { ...content, open_in_new_tab: false } },
    { name: 'u', type: 'url', default: { type: 'CONTENT', content_id: '1234567' } },
    { name: 'ext', type: 'link', default: { url: { type: 'EXTERNAL', href: 'https://example.com/x' } } },
    { name: 'kept', type: 'link', default: { url: { type: 'CONTENT', content_id: 1234567, href: '/already' } } },
    { name: 'btns', type: 'group', occurrence: { min: 0, max: 5, default: 1 }, default: [{ b: { link: content } }], children: [
      { name: 'b', type: 'group', children: [{ name: 'link', type: 'link' }] },
    ] },
  ];
  const files = {
    'theme/modules/links.module/module.html': '{{ module|tojson }}',
    'theme/modules/links.module/fields.json': JSON.stringify(linkFields),
  };
  const store = new SqliteContent(':memory:');
  importContentJson(store, { pages: [{ id: '1234567', name: 'Platform', slug: 'platform', url: 'https://www.example.com/platform/' }, { id: '2345678', name: 'Other', slug: 'other' }] });
  const env = createHublEnvironment({ loader: new MemoryLoader(files), providers: { content: store }, site: { domain: 'www.example.com' } });
  const render = (e: typeof env, args = '') => {
    const d = e.fromString(`{% module "m" path="../modules/links" no_wrapper="true" ${args} %}`, PAGE).renderWithDetails({});
    return { v: JSON.parse(d.output) as Record<string, any>, warnings: d.warnings.map((w) => w.message) };
  };
  const URL = 'https://www.example.com/platform/';

  test('link and url defaults, and links nested in repeater groups, get the page\'s URL', () => {
    const { v, warnings } = render(env);
    assert.deepEqual(v.cta.url, { content_id: 1234567, type: 'CONTENT', href: URL, href_with_scheme: URL });
    assert.equal(v.u.href, URL);
    assert.equal(v.u.href_with_scheme, URL);
    assert.equal(v.btns[0].b.link.url.href_with_scheme, URL);
    assert.deepEqual(warnings, []);
  });
  test('an EXTERNAL link and an href that is already there are unchanged', () => {
    const { v } = render(env);
    assert.deepEqual(v.ext.url, { content_id: null, type: 'EXTERNAL', href: 'https://example.com/x', href_with_scheme: 'https://example.com/x' });
    assert.equal(v.kept.url.href, '/already');
    assert.equal(v.kept.url.href_with_scheme, '/already');
  });
  test('a tag argument pointing to a page gets its URL; without the API\'s url, the site domain and slug', () => {
    const { v } = render(env, 'cta=\'{"url": {"type": "CONTENT", "content_id": 2345678}}\'');
    assert.equal(v.cta.url.href, 'https://www.example.com/other');
    assert.equal(v.cta.url.href_with_scheme, 'https://www.example.com/other');
  });
  test('pointing a link with an href at a page drops the old href, in a tag argument or a group\'s default', () => {
    const { v } = render(env, 'ext=\'{"url": {"type": "CONTENT", "content_id": 1234567}}\' u=\'{"content_id": 2345678}\'');
    assert.deepEqual(v.ext.url, { content_id: 1234567, type: 'CONTENT', href: URL, href_with_scheme: URL });
    assert.equal(v.u.href, 'https://www.example.com/other');
    const genv = createHublEnvironment({ loader: new MemoryLoader({
      'g.module/module.html': '{{ module.g.link.url.href }}|{{ module.g.link.open_in_new_tab }}',
      'g.module/fields.json': JSON.stringify([{ name: 'g', type: 'group', default: { link: content }, children: [
        { name: 'link', type: 'link', default: { url: { type: 'EXTERNAL', href: '/old' }, open_in_new_tab: true } },
      ] }]),
    }), providers: { content: store } });
    assert.equal(genv.fromString('{% module "m" path="/g" no_wrapper="true" %}').render(), `${URL}|true`);
    // A dict that only changes a flag keeps the href.
    assert.equal(render(env, 'ext=\'{"open_in_new_tab": true}\'').v.ext.url.href, 'https://example.com/x');
    // So does one that doesn't point it at a page (no CONTENT type, or no content_id).
    const keep = render(env, 'ext=\'{"url": {"content_id": 5}}\' kept=\'{"url": {"content_id": null}}\'');
    assert.equal(keep.v.ext.url.href, 'https://example.com/x');
    assert.equal(keep.v.kept.url.href, '/already');
  });
  test('a CONTENT link with an empty content_id is left alone, without a warning', () => {
    const { v, warnings } = render(env, 'cta=\'{"url": {"type": "CONTENT", "content_id": ""}}\'');
    assert.equal(v.cta.url.href_with_scheme, '');
    assert.deepEqual(warnings, []);
  });
  test('a page that isn\'t loaded leaves the href empty, with one warning per module and page', () => {
    const { v, warnings } = render(env, 'cta=\'{"url": {"type": "CONTENT", "content_id": 999}}\' u=\'{"type": "CONTENT", "content_id": 999}\'');
    assert.equal(v.cta.url.href_with_scheme, '');
    assert.equal(v.u.href_with_scheme, '');
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /^module "m": a link to page 999 .*no page with that id/);
  });
  test('without a page store, the warning says how to load pages', () => {
    const { v, warnings } = render(createHublEnvironment({ loader: new MemoryLoader(files) }));
    assert.equal(v.cta.url.href_with_scheme, '');
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /no pages are loaded, so href is none \(and href_with_scheme keeps what it had\); import some with "hublocal content import"/);
    // Each module that links to the page gets its own warning.
    const two = createHublEnvironment({ loader: new MemoryLoader(files) })
      .fromString('{% module "a" path="../modules/links" %}{% module "b" path="../modules/links" %}', PAGE).renderWithDetails({});
    assert.deepEqual(two.warnings.map((w) => w.message.slice(0, 12)), ['module "a": ', 'module "b": ']);
  });
  test('a page that isn\'t loaded keeps href_with_scheme whether href is null or not saved at all', () => {
    const fields = [
      { name: 'missing', type: 'url', default: { type: 'CONTENT', content_id: 5, href_with_scheme: 'https://example.com/old' } },
      { name: 'nulled', type: 'url', default: { type: 'CONTENT', content_id: 5, href: null, href_with_scheme: 'https://example.com/old' } },
      { name: 'external', type: 'url', default: { type: 'EXTERNAL', href_with_scheme: 'https://example.com/old' } },
    ];
    const e = createHublEnvironment({ loader: new MemoryLoader({
      'k.module/module.html': '{{ module.missing.href_with_scheme }}|{{ module.nulled.href_with_scheme }}|{{ module.external.href_with_scheme }}',
      'k.module/fields.json': JSON.stringify(fields),
    }) });
    assert.equal(e.fromString('{% module "m" path="/k" no_wrapper="true" %}').render(), 'https://example.com/old|https://example.com/old|');
  });
});

describe('hubdbrow columns', () => {
  const db = new SqliteHubDb(':memory:');
  db.createTable({
    id: 7654321, name: 'resources', label: 'Resources',
    columns: [
      { name: 'excerpt', type: 'TEXT' },
      { name: 'featured_image', type: 'IMAGE' },
      { name: 'categories', type: 'MULTISELECT', options: ['guide', 'video'] },
    ],
  });
  db.insertRows('resources', [
    { hs_id: 1234567, path: 'first-guide', name: 'First guide', values: { excerpt: 'Short text', featured_image: { url: 'https://cdn.example.com/a.png', width: 10, height: 20, altText: 'A' }, categories: ['guide'] } },
  ]);
  const fields = [
    { name: 'items', type: 'group', occurrence: { min: 0, max: 10, default: 1 }, default: [{ res: { id: 1234567 } }], children: [
      { name: 'res', type: 'hubdbrow', table_name_or_id: '7654321', default: { id: null } },
    ] },
    { name: 'byname', type: 'hubdbrow', table_name_or_id: 'resources', default: { id: '1234567' } },
    { name: 'unset', type: 'hubdbrow', table_name_or_id: 'resources', default: { id: null } },
  ];
  const files = {
    'theme/modules/res.module/module.html': '{% for item in module.items %}{% set row = item.res %}{% if row and row.id %}[{{ row.columns.hs_name }}|{{ row.columns.hs_path }}|{{ row.columns.excerpt }}|{{ row.columns.featured_image.url }}|{{ row.columns.categories[0].name }}]{% endif %}{% endfor %}|{{ module.byname.columns.hs_name }}|{{ module.unset.columns is defined }}',
    'theme/modules/res.module/fields.json': JSON.stringify(fields),
  };
  const render = (e: ReturnType<typeof createHublEnvironment>, args = '') => e.fromString(`{% module "m" path="../modules/res" no_wrapper="true" ${args} %}`, PAGE).renderWithDetails({});
  const env = createHublEnvironment({ loader: new MemoryLoader(files), providers: { hubdb: db } });

  test('a value with an id gets the row as columns, as hubdb_table_row gives it', () => {
    const r = render(env);
    assert.equal(r.output, '[First guide|first-guide|Short text|https://cdn.example.com/a.png|guide]|First guide|false');
    assert.deepEqual(r.warnings, []);
    // Image and multiselect columns print as hubdb_table_row's do.
    const same = env.fromString('{% set a = hubdb_table_row(7654321, 1234567) %}{{ a.featured_image }}|{{ a.categories }}').render();
    const cols = env.fromString('{% module "m" path="../modules/res" no_wrapper="true" export_to_template_context=True %}{% set c = widget_data.m.items[0].res.columns %}{{ c.featured_image }}|{{ c.categories }}', PAGE).render();
    assert.equal(cols, same);
  });
  test('tag arguments and repeater items get columns too; an item without an id gets none', () => {
    assert.match(render(env, 'items=\'[{"res": {"id": 1234567}}, {"res": {"id": null}}]\'').output, /^\[First guide\|[^\]]*\]\|First guide\|false$/);
  });
  test('a row or table that isn\'t loaded gives empty columns, with one warning per module and row', () => {
    const r = render(env, 'items=\'[{"res": {"id": 999}}, {"res": {"id": 999}}]\' byname=\'{"id": 5, "table_id": "nosuch"}\'');
    assert.equal(r.output, '[||||][||||]||false');
    assert.deepEqual(r.warnings.map((w) => w.message.replace(/, so.*/, '')), [
      'module "m": a hubdbrow value gets the row\'s values as columns, and there\'s no row 999 in table "resources"',
      'module "m": a hubdbrow value gets the row\'s values as columns, and HubDB table "nosuch" does not exist',
    ]);
    const none = render(createHublEnvironment({ loader: new MemoryLoader(files) }));
    assert.match(none.warnings[0].message, /no HubDB data source is configured, so its columns are empty/);
  });
});
