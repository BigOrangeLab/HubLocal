// SPDX-License-Identifier: GPL-3.0-or-later
//
// HubDB dynamic pages (src/hubl/dynamic-pages.ts), from render and from serve.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createHublEnvironment, MemoryLoader, SqliteHubDb } from '../src/index.ts';
import { createDevServer, type DevServer } from '../src/server/index.ts';
import { resolveDynamicPage } from '../src/hubl/dynamic-pages.ts';

function makeDb(file = ':memory:'): SqliteHubDb {
  const db = new SqliteHubDb(file);
  db.createTable({ id: 20, name: 'sessions', columns: [{ name: 'title', type: 'TEXT' }] });
  db.insertRows('sessions', [{ hs_id: 1, hs_path: 'keynote', hs_name: 'Keynote', title: 'Opening' }]);
  db.createTable({ id: 10, name: 'events', columns: [{ name: 'city', type: 'TEXT' }] });
  db.insertRows('events', [
    { hs_id: 1, hs_path: 'boston', hs_name: 'Boston 2026', city: 'Boston', hs_child_table_id: 20 },
    { hs_id: 2, hs_path: 'paris', hs_name: 'Paris 2026', city: 'Paris' },
    { hs_id: 3, hs_path: 'a b', hs_name: 'Space', city: 'S' },
    { hs_id: 4, hs_path: 'a%20b', hs_name: 'Literal', city: 'L' },
  ]);
  return db;
}

const TPL = '{{ dynamic_page_route_level }}|{{ dynamic_page_hubdb_table_id }}|{{ dynamic_page_hubdb_row.hs_name }}|{{ dynamic_page_hubdb_row.city }}{{ dynamic_page_hubdb_row.title }}';

const render = (db: SqliteHubDb | undefined, dynamicPage?: { table: string | number; path?: string }) =>
  createHublEnvironment({ loader: new MemoryLoader({ p: TPL }), providers: { hubdb: db }, site: dynamicPage ? { dynamicPage } : {} })
    .getTemplate('p').renderWithDetails({});

test('no dynamic page: the globals are undefined, as in a HubSpot template preview', () => {
  const r = createHublEnvironment({ loader: new MemoryLoader({ p: '[{{ dynamic_page_hubdb_row is defined }}|{{ dynamic_page_route_level is defined }}|{{ request.path_param_dict }}]' }) }).getTemplate('p').renderWithDetails({});
  assert.equal(r.output, '[false|false|{}]');
});

test('listing page, row page and child-table row page', () => {
  const db = makeDb();
  assert.equal(render(db, { table: 'events' }).output, '0|10||');
  assert.equal(render(db, { table: 'events', path: 'boston' }).output, '1|10|Boston 2026|Boston');
  assert.equal(render(db, { table: 10, path: 'PARIS' }).output, '1|10|Paris 2026|Paris');
  assert.equal(render(db, { table: 'events', path: 'boston/keynote' }).output, '2|20|Keynote|Opening');
});

test('a row page\'s title is the row\'s hs_name; the listing page keeps the page\'s (#36)', () => {
  const tpl = '{{ page_meta.html_title }}|{{ content.html_title }}|{{ content.name }}';
  const r = (path?: string) => createHublEnvironment({ loader: new MemoryLoader({ p: tpl }), providers: { hubdb: makeDb() }, site: { dynamicPage: { table: 'events', path }, content: { html_title: 'Events', name: 'Events page' } } })
    .getTemplate('p').renderWithDetails({}).output;
  assert.equal(r('boston'), 'Boston 2026|Boston 2026|Events page');
  assert.equal(r('boston/keynote'), 'Keynote|Keynote|Keynote');
  assert.equal(r(), 'Events|Events|Events page');
  assert.equal(r('nowhere'), 'Events|Events|Events page');
  // A missing row is still one 404 warning, even when only page_meta is read.
  const missing = createHublEnvironment({ loader: new MemoryLoader({ p: tpl }), providers: { hubdb: makeDb() }, site: { dynamicPage: { table: 'events', path: 'nowhere' } } }).getTemplate('p').renderWithDetails({});
  assert.equal(missing.warnings.length, 1);
  assert.match(missing.warnings[0].message, /404/);
});

test('a row\'s mapped description and image reach page_meta, and content keeps the page\'s own (#141)', () => {
  const db = new SqliteHubDb(':memory:');
  db.createTable({ id: 20, name: 'kids', columns: [{ id: 1, name: 'title', type: 'TEXT' }], dynamicMetaTags: { DESCRIPTION: 1 } });
  db.insertRows('kids', [{ hs_id: 1, hs_path: 'kid', hs_name: 'Kid & <b>co</b>', title: 'Kid text' }]);
  db.createTable({ id: 10, name: 'team', columns: [{ id: 5, name: 'bio', type: 'TEXT' }, { id: 7, name: 'photo', type: 'IMAGE' }], dynamicMetaTags: { DESCRIPTION: 5, FEATURED_IMAGE_URL: 7 } });
  db.insertRows('team', [
    { hs_id: 1, hs_path: 'ada', hs_name: 'Ada', bio: 'Fish & "x" \'y\'', photo: { url: 'https://example.com/a.png?a=1&b=2', width: 640, height: 480, altText: 'Row alt', type: 'image' }, hs_child_table_id: 20 },
    { hs_id: 2, hs_path: 'bob', hs_name: 'Bob' },
  ]);
  const tpl = '{{ page_meta.meta_description }}|{{ content.meta_description }}|{{ page_meta.featured_image_url }}|{{ content.featured_image }}|{{ page_meta.featured_image_alt_text }}|{{ page_meta.featured_image_width }}x{{ page_meta.featuredImageHeight }}|{{ page_meta.name }}|{{ content.name }}|{{ content.title }}';
  const r = (path: string, vars = {}) => createHublEnvironment({ loader: new MemoryLoader({ p: tpl }), providers: { hubdb: db }, site: { dynamicPage: { table: 'team', path }, content: { name: 'Team', meta_description: 'Own', featured_image: 'own.png', featured_image_alt_text: 'Own alt' } } })
    .getTemplate('p').renderWithDetails(vars).output;
  assert.equal(r('ada'), 'Fish &amp; &quot;x&quot; \'y\'|Own|https://example.com/a.png?a=1&b=2|own.png||640x480|Team|Team|Ada');
  // Empty cells and the listing page fall back to the page's own.
  assert.equal(r('bob'), 'Own|Own|own.png|own.png|Own alt|0x0|Team|Team|Bob');
  assert.match(r(''), /^Own\|Own\|own.png\|own.png\|Own alt\|0x0\|Team\|Team\|/);
  // A child row uses its own table's mapping, and its name is the page's name.
  assert.equal(r('ada/kid'), 'Kid text|Own|own.png|own.png|Own alt|0x0|Kid &amp; &lt;b&gt;co&lt;/b&gt;|Kid & <b>co</b>|Kid & <b>co</b>');
  // Values passed to the render win.
  assert.match(r('ada', { content: { meta_description: 'Given', featured_image: 'g.png' } }), /^Given\|Given\|g.png\|g.png\|/);
});

test('a path with no row warns and leaves the globals empty', () => {
  const db = makeDb();
  for (const path of ['nowhere', 'paris/keynote', 'boston/nothing', 'a/b/c']) {
    const r = render(db, { table: 'events', path });
    assert.equal(r.output, '|||', path);
    assert.equal(r.warnings.length, 1, path);
    assert.match(r.warnings[0].message, /404/);
  }
  assert.match(render(undefined, { table: 'events' }).warnings[0].message, /no HubDB data source/);
});

test('resolveDynamicPage', () => {
  const db = makeDb();
  const p = resolveDynamicPage(db, { table: 'events', path: '/boston/keynote/' });
  assert.equal(p.level, 2);
  assert.equal(p.rowTable.name, 'sessions');
  assert.throws(() => resolveDynamicPage(db, { table: 'nope' }), /does not exist/);
  assert.throws(() => resolveDynamicPage(db, { table: 'events', path: 'paris/x' }), /no child table/);
});

describe('serve: routes with hubdbTable', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hublocal-dyn-'));
  let dev: DevServer;
  let base: string;
  before(async () => {
    mkdirSync(join(dir, 'templates'));
    writeFileSync(join(dir, 'templates/event.html'), `${TPL}|{{ request.path }}`);
    writeFileSync(join(dir, 'templates/about.html'), `about {{ dynamic_page_route_level is defined }}`);
    mkdirSync(join(dir, 'events'));
    writeFileSync(join(dir, 'events/main.css'), 'css');
    dev = createDevServer({
      root: dir, reload: false,
      routes: { '/events': { template: 'templates/event.html', hubdbTable: 'events' }, '/about': 'templates/about.html' },
      env: { providers: { hubdb: makeDb() } },
      // A dynamicPage in the site file doesn't make every page dynamic.
      site: () => ({ dynamicPage: { table: 'events', path: 'boston' } }),
    });
    await new Promise<void>((done) => dev.server.listen(0, '127.0.0.1', () => done()));
    base = `http://127.0.0.1:${(dev.server.address() as AddressInfo).port}`;
  });
  after(async () => { await dev.close(); rmSync(dir, { recursive: true, force: true }); });

  test('/events lists, /events/{path} and /events/{path}/{child path} show rows', async () => {
    assert.equal(await (await fetch(`${base}/events`)).text(), '0|10|||/events');
    assert.equal(await (await fetch(`${base}/events/boston/`)).text(), '1|10|Boston 2026|Boston|/events/boston/');
    assert.equal(await (await fetch(`${base}/events/boston/keynote`)).text(), '2|20|Keynote|Opening|/events/boston/keynote');
  });
  test('URL parts are decoded once, after splitting', async () => {
    assert.match(await (await fetch(`${base}/events/a%20b`)).text(), /^1\|10\|Space/);
    assert.match(await (await fetch(`${base}/events/a%2520b`)).text(), /^1\|10\|Literal/);
    assert.equal((await fetch(`${base}/events/boston%2Fkeynote`)).status, 404);
  });
  test('a theme file below a dynamic route is still served; site dynamicPage is ignored', async () => {
    assert.equal(await (await fetch(`${base}/events/main.css`)).text(), 'css');
    assert.equal(await (await fetch(`${base}/about`)).text(), 'about false');
  });
  test('a path with no row is a 404, as on HubSpot', async () => {
    const r = await fetch(`${base}/events/nowhere`);
    assert.equal(r.status, 404);
    assert.match(await r.text(), /no row in HubDB table/);
  });
});

test('hublocal render --hubdb-table / --hubdb-path', async () => {
  const { spawnSync } = await import('node:child_process');
  const dir = mkdtempSync(join(tmpdir(), 'hublocal-dyncli-'));
  try {
    makeDb(join(dir, 'h.sqlite')).close();
    writeFileSync(join(dir, 'event.html'), TPL);
    const cli = join(import.meta.dirname, '..', 'src', 'cli', 'index.ts');
    const run = (...a: string[]) => spawnSync(process.execPath, [cli, 'render', join(dir, 'event.html'), '--db', join(dir, 'h.sqlite'), ...a], { encoding: 'utf8' });
    assert.equal(run('--hubdb-table', 'events', '--hubdb-path', 'boston/keynote').stdout, '2|20|Keynote|Opening');
    assert.equal(run('--hubdb-table', '10').stdout, '0|10||');
    const bad = run('--hubdb-table', 'events', '--hubdb-path', 'nowhere');
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /no row in HubDB table "events" has the path "nowhere"/);
    assert.match(run('--hubdb-path', 'x').stderr, /needs --hubdb-table/);
    assert.match(run('--hubdb-table', 'events', '--hubdb-path', 'a%20b').stdout, /Literal/);
    const serve = spawnSync(process.execPath, [cli, 'serve', '--root', dir, '--hubdb-table', 'events'], { encoding: 'utf8' });
    assert.match(serve.stderr, /are for render/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
