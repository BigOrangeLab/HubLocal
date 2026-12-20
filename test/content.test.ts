// SPDX-License-Identifier: GPL-3.0-or-later
//
// Content lookups (src/hubl/content.ts) and the content store
// (src/providers/content-*.ts), following the hs_content_* cases in
// oracle/hubspot-cases.json. The page below is made up, in the CMS v3 API's shape.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHublEnvironment, MemoryLoader, SqliteContent, importContentJson } from '../src/index.ts';
import { checkSiteConfig } from '../src/hubl/site.ts';

const page = {
  id: '1001', name: 'About', slug: 'about', htmlTitle: 'About us', state: 'PUBLISHED_OR_SCHEDULED', currentState: 'PUBLISHED',
  templatePath: 'theme/templates/about.html', publishDate: '2026-01-02T03:04:05Z', createdAt: '2026-01-01T00:00:00Z', url: 'https://www.example.com/about', language: null,
};
const home = { id: '1002', name: 'Home', slug: '', htmlTitle: 'home', state: 'DRAFT', templatePath: '/theme/templates/home.html' };
const file = { id: '2001', name: 'logo', extension: 'png', url: 'https://cdn.example.com/logo.png', width: 200, height: 100 };

const store = new SqliteContent(':memory:');
importContentJson(store, { pages: { results: [page, home] }, files: [file] });

const render = (t: string, site = {}) =>
  createHublEnvironment({ loader: new MemoryLoader({ 'p.html': t }), providers: { content: store }, site }).getTemplate('p.html').renderWithDetails({});

test('content_by_id gives the page as a Java bean', () => {
  const r = render('{% set x = content_by_id(1001) %}{{ type(x) }}|{{ x.name }}|{{ x.html_title }}|{{ x.state }}|{{ x.template_path }}|{{ type(x.publish_date) }}|{{ x.id }}|{{ x.absolute_url }}|{{ x.label }}|{{ x }}');
  assert.equal(r.output, 'unknown|About|About us|PUBLISHED_OR_SCHEDULED|/theme/templates/about.html|datetime|1001|https://www.example.com/about|About|Page 1001 About us');
  assert.deepEqual(r.warnings, []);
  assert.equal(render('{{ content_by_id("1001").name }}|{{ content_by_id(1002).absolute_url }}', { domain: 'ex.test' }).output, 'About|https://ex.test/');
});

test('content_by_ids maps found ids to pages; missing ones give null or {} with a warning', () => {
  assert.equal(render('{% set x = content_by_ids([1001, 1002, 7]) %}{{ type(x) }}|{{ x|length }}|{% for k, v in x.items() %}{{ k }}:{{ v.name }};{% endfor %}').output, 'dict|2|1001:About;1002:Home;');
  // Java HashMap order of the ids, whatever the order asked (checked on a portal with 16 posts).
  assert.equal(render('{% for k, v in content_by_ids([1002, 1001]).items() %}{{ k }},{% endfor %}').output, '1001,1002,');
  const r = render('[{{ content_by_id(7) }}|{{ content_by_ids([7]) }}|{{ content_by_id("x") }}]');
  assert.equal(r.output, '[|{}|]');
  assert.equal(r.warnings.length, 3);
  assert.match(r.warnings[0].message, /no page with that id/);
});

test('content_by_ids is in HashMap order, has number keys, and warns for each id it drops', () => {
  assert.equal(render('{{ content_by_ids([1002, 1001]) }}').output.replace(/=Page \d+ [^,}]*/g, ''), '{1001, 1002}');
  assert.equal(render('{% for k in content_by_ids([1001]).keys() %}{{ type(k) }}|{{ k + 1 }}{% endfor %}|{{ content_by_ids([1001])[1001].name }}|{{ content_by_ids([1001])["1001"].name }}|{{ 1001 in content_by_ids([1001]) }}').output, 'long|1002|About|About|true');
  assert.equal(render('{% set d = content_by_ids([1002, 1001]) %}{% for k, v in d.items() %}{{ type(k) }}:{{ k + 1 }}:{{ v.name }};{% endfor %}|{{ d.size() }}|{{ d.containsKey(1001) }}|{{ d.copy()|length }}|{{ dict(d)|length }}|{% for k in d.copy().keys() %}{{ k + 1 }};{% endfor %}').output, 'long:1002:About;long:1003:Home;|2|true|2|2|1002;1003;');
  const r = render('{{ content_by_ids([1001, "x", 7])|length }}');
  assert.equal(r.output, '1');
  assert.equal(r.warnings.length, 2);
  assert.match(r.warnings[0].message, /"x" isn't an id/);
  assert.match(r.warnings[1].message, /no page with id 7/);
  const d = render('{{ content_by_ids({"a": 1001}) }}');
  assert.equal(d.output, '{}');
  assert.match(d.warnings[0].message, /expects a list of ids/);
});

test('ids are stored as whole numbers, so "007" is found as 7', () => {
  const s = new SqliteContent(':memory:');
  importContentJson(s, { pages: [{ id: '007', name: 'Seven' }] });
  assert.equal(s.get('page', '7')?.name, 'Seven');
  assert.throws(() => importContentJson(s, { pages: [{ id: {} }] }), /whole number/);
  assert.throws(() => importContentJson(s, { pages: [{ id: -3 }] }), /whole number/);
});

test('file_by_id and files_by_ids read files', () => {
  assert.equal(render('{{ file_by_id(2001).url }}|{{ files_by_ids([2001])|length }}').output, 'https://cdn.example.com/logo.png|1');
});

// As a portal gives them (hs_file_by_id_shape, hs_file_by_id_print).
test('a file is a FileMetadata bean, as on HubSpot', () => {
  const f = { id: '450663731905', name: 'pic', extension: 'png', type: 'IMG', size: 100, encoding: 'png', width: 40, height: 30,
    url: 'https://9.fs1.hubspotusercontent-na2.net/hubfs/9/f/pic.png', path: '/f/pic.png', parentFolderId: '77', access: 'PUBLIC_INDEXABLE',
    createdAt: '2026-12-20T01:56:19.555Z', updatedAt: '2026-12-20T01:56:19.555Z', archived: false };
  const doc = { ...f, id: '450671816427', name: 'doc', extension: 'pdf', type: 'DOCUMENT', encoding: 'unknown', size: 591, width: undefined, height: undefined, path: '/f/doc.pdf' };
  const s = new SqliteContent(':memory:');
  importContentJson(s, { files: [f, doc] });
  const env = createHublEnvironment({ providers: { content: s } });
  const out = (t: string) => env.renderString(t);
  assert.equal(out('{% set f = file_by_id(450663731905) %}{{ type(f) }}|{{ f }}'),
    "unknown|FileMetadata{id=450663731905, portalId=9, name='pic', type='IMG', fileAccess=null, encoding='png', size=100, cloudKey='hubfs/9/f/pic.png'}");
  assert.equal(out('{% set f = file_by_id(450663731905) %}{{ f.title }}|{{ f.folder_id }}|{{ f.friendly_url }}|{{ f.width }}x{{ f.height }}|{{ f.created }}|{{ f.access }}|{{ f.path|string }}'),
    'pic|77|https://9.fs1.hubspotusercontent-na2.net/hubfs/9/f/pic.png|40x30|1797731779555|VISIBLE_IN_APP_PUBLIC_TO_ALL_INDEXABLE|null');
  assert.match(out('{{ file_by_id(450671816427) }}'), /encoding='null'/);
  // Java HashMap order of the Long ids, not the order asked; a for loop over it gives the files, as on HubSpot.
  assert.equal(out('{% for f in files_by_ids([450663731905, 450671816427]) %}{{ f.name }},{% endfor %}'), 'doc,pic,');
});

test('follow_me_links comes from the site config; the other lookups warn and give HubSpot\'s empty values', () => {
  assert.equal(render('{{ follow_me_links()|length }}|{{ follow_me_links()[0].service }}', { followMeLinks: [{ service: 'LinkedIn', url: 'https://www.linkedin.com/company/acme' }] }).output, '1|LinkedIn');
  const r = render('[{{ follow_me_links() }}|{{ postal_location("02139") }}|{{ get_public_template_url_by_id(1) }}|{{ topic_cluster_by_content_id(1) }}|{{ oembed({"url": "https://x"}) }}]');
  assert.equal(r.output, '[[]||||]');
  assert.equal(r.warnings.length, 4);
  assert.throws(() => checkSiteConfig({ followMeLinks: 'x' }), /followMeLinks/);
});

test('without a store, lookups warn how to load content', () => {
  const env = createHublEnvironment({ loader: new MemoryLoader({ 'p.html': '[{{ content_by_id(1) }}]' }) });
  const r = env.getTemplate('p.html').renderWithDetails({});
  assert.equal(r.output, '[]');
  assert.match(r.warnings[0].message, /hublocal content import/);
});

test('import checks its input and replaces on request', () => {
  const s = new SqliteContent(':memory:');
  assert.throws(() => importContentJson(s, []), /JSON object/);
  assert.throws(() => importContentJson(s, { pages: [{ name: 'x' }] }), /no "id"/);
  assert.deepEqual(s.list('page'), []);
  importContentJson(s, { pages: [page] });
  importContentJson(s, { pages: [home] }, { replace: true });
  assert.deepEqual(s.list('page').map((p) => p.id), ['1002']);
});
