// SPDX-License-Identifier: GPL-3.0-or-later
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, existsSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { SqliteHubDb, createHublEnvironment, importJson, importCsv, pullTable, MemoryLoader } from '../src/index.ts';
import { pullAllTables } from '../src/providers/hubdb-import.ts';

const render = (db: SqliteHubDb, tpl: string) => {
  const env = createHublEnvironment({ loader: new MemoryLoader({}), providers: { hubdb: db } });
  return env.fromString(tpl).renderWithDetails({});
};

describe('HubDB: foreign rows', () => {
  test('a self-referencing table renders without resolving every row', () => {
    const db = new SqliteHubDb();
    db.createTable({ id: 10, name: 'people', columns: [{ name: 'who', type: 'TEXT' }, { name: 'boss', type: 'FOREIGN_ID', foreignTableId: 10 }] });
    db.insertRows('people', [{ hs_id: 1, who: 'Ada', boss: '2' }, { hs_id: 2, who: 'Bea', boss: '1' }]);
    const r = render(db, '{% for p in hubdb_table_rows("people") %}{{ p.who }}>{{ p.boss[0].who }}>{{ p.boss[0].boss[0].who }};{% endfor %}');
    assert.equal(r.output, 'Ada>Bea>Ada;Bea>Ada>Bea;');
    assert.deepEqual(r.warnings, []);
  });
  test('a foreign table that is not in the store leaves the references', () => {
    const db = new SqliteHubDb();
    db.createTable({ id: 11, name: 'posts', columns: [{ name: 'title', type: 'TEXT' }, { name: 'tags', type: 'FOREIGN_ID', foreignTableId: 999 }] });
    db.insertRows('posts', [{ hs_id: 1, title: 'Hi', tags: '5,6' }]);
    const r = render(db, '{% for p in hubdb_table_rows("posts") %}{{ p.title }}:{{ p.tags|map(attribute="id")|join(",") }}{% endfor %}');
    assert.equal(r.output, 'Hi:5,6');
    assert.deepEqual(r.warnings, []);
  });
});

describe('HubDB: queries', () => {
  const db = new SqliteHubDb();
  db.createTable({ name: 'q', columns: [{ name: 'kind', type: 'SELECT', options: ['a', 'b'] }, { name: 'city', type: 'TEXT' }, { name: 'loc', type: 'LOCATION' }] });
  db.insertRows('q', [
    { hs_id: 1, kind: 'a', city: 'ÉCOLE', loc: '1,1' },
    { hs_id: 2, kind: 'b', city: 'Zürich', loc: '2,2' },
    { hs_id: 3, city: 'Oslo', loc: '3,3' },
  ]);
  const ids = (q: string) => db.getRows('q', q).map((r) => r.hs_id);
  test('ne, nin and not_like leave out empty cells, as on HubSpot', () => {
    assert.deepEqual(ids('kind__ne=a'), [2]);
    assert.deepEqual(ids('kind__nin=a'), [2]);
    const e = new SqliteHubDb();
    e.createTable({ id: 2, name: 'f', columns: [{ name: 't', type: 'TEXT' }] });
    e.insertRows('f', [{ hs_id: 7, t: 'x' }]);
    e.createTable({ id: 1, name: 'e', columns: [{ name: 't', type: 'TEXT' }, { name: 'n', type: 'NUMBER' }, { name: 'm', type: 'MULTISELECT', options: ['a', 'b'] }, { name: 'd', type: 'DATE' }, { name: 'r', type: 'FOREIGN_ID', foreignTableId: 2 }] });
    e.insertRows('e', [{ hs_id: 1, t: 'x', n: 1, m: 'a,b', d: 5, r: '7', hs_child_table_id: 2 }, { hs_id: 2 }]);
    const eids = (q: string) => e.getRows('e', q).map((r) => r.hs_id);
    for (const q of ['t__ne=z', 't__not_like=z', 'n__ne=9', 'n__nin=8,9', 'm__ne=a', 'm__nin=a', 'd__ne=9']) assert.deepEqual(eids(q), [1], q);
    assert.deepEqual(eids('m__ne=b,a'), []);
    assert.throws(() => eids('r__nin=7'), /doesn't work on FOREIGN_ID/);
    assert.throws(() => eids('r__in=7,8'), /has the id 8/);
    assert.throws(() => eids('n__ne='), /is not a number/);
    // No child table counts as 0, not as empty.
    assert.deepEqual(eids('hs_child_table_id=0'), [2]);
    assert.deepEqual(eids('hs_child_table_id__is_null='), []);
  });
  test('icontains folds non-ASCII case', () => {
    assert.deepEqual(ids('city__icontains=école'), [1]);
    assert.deepEqual(ids('city__icontains=ZÜR'), [2]);
  });
  test('getRowByPath folds non-ASCII case', () => {
    db.insertRows('q', [{ hs_id: 4, hs_path: 'Été', city: 'x', loc: '4,4' }]);
    assert.equal(db.getRowByPath('q', 'ÉTÉ')?.hs_id, 4);
  });
  test('inherited object keys are not system columns', () => {
    assert.throws(() => db.getRows('q', 'constructor=1'), /does not exist/);
  });
  test('malformed geo_distance values are errors', () => {
    assert.throws(() => db.getRows('q', 'geo_distance(loc,1.2.3,1)__lt=5'), /numeric latitude/);
    assert.throws(() => db.getRows('q', 'geo_distance(loc,1,1)__contains=5'), /numeric comparisons/);
  });
});

describe('HubDB: import', () => {
  test('a failed --replace keeps the old table', () => {
    const db = new SqliteHubDb();
    importJson(db, { id: 5, name: 't', columns: [{ name: 'a', type: 'TEXT' }], rows: [{ id: 1, values: { a: 'old' } }] });
    assert.throws(() => importJson(db, { id: 5, name: 't', columns: [{ name: 'a', type: 'TEXT' }], rows: [{ id: 1, values: { nope: 'x' } }] }, { replace: true }), /Unknown column/);
    assert.equal(db.getRow('t', 1)?.a, 'old');
    assert.throws(() => db.createTable({ name: 't', columns: [{ name: 'B', type: 'TEXT' }] }, { replace: true }), /lowercase/);
    assert.equal(db.getRow('t', 1)?.a, 'old');
  });
  test('a multi-table import is all or nothing', () => {
    const db = new SqliteHubDb();
    assert.throws(() => importJson(db, [
      { name: 'ok', columns: [] },
      { name: 'bad', columns: [{ name: 'x', type: 'NOPE' }] },
    ]), /unknown type/);
    assert.equal(db.listTables().length, 0);
  });
  test('warns when ids are missing, and --id sets the table id', () => {
    const db = new SqliteHubDb();
    const warnings: string[] = [];
    importJson(db, { name: 'f', columns: [{ name: 'a', type: 'TEXT' }], rows: [{ path: 'x', values: { a: '1' } }] }, { id: 777, onWarning: (m) => warnings.push(m) });
    assert.equal(db.getTable(777)?.name, 'f');
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /ids for 1 of 1 rows/);
    assert.match(warnings[0], /hubdb pull/);
    const quiet: string[] = [];
    importJson(db, { id: 8, name: 'g', columns: [], rows: [{ id: 1, values: {} }] }, { onWarning: (m) => quiet.push(m) });
    assert.deepEqual(quiet, []);
  });
  test('the missing-ids warning reads well when both are missing, and a second import suggests --replace', () => {
    const db = new SqliteHubDb();
    const warnings: string[] = [];
    importJson(db, { name: 'h', columns: [], rows: [{ values: {} }] }, { onWarning: (m) => warnings.push(m) });
    assert.match(warnings[0], /^Table "h" has no table id or row ids /);
    assert.throws(() => importJson(db, { name: 'h', columns: [] }), /already exists; import with --replace/);
  });
  test('bad ids and locations are reported', () => {
    const db = new SqliteHubDb();
    db.createTable({ name: 'v', columns: [{ name: 'loc', type: 'LOCATION' }] });
    assert.throws(() => db.insertRows('v', [{ hs_id: 'abc' }]), /isn't a whole number/);
    assert.throws(() => db.insertRows('v', [{ hs_id: 1, loc: '42' }]), /latitude and a longitude/);
    assert.throws(() => importJson(db, { id: 'x1', name: 'w', columns: [] }), /isn't a whole number/);
  });
  test('CSV: leading zeros stay text; hs_ headers in any case; bad --type and clashing headers fail', () => {
    const db = new SqliteHubDb();
    const t = importCsv(db, 'HS_PATH,zip,n\na,02134,1\nb,10001,2\n', { name: 'zips' });
    assert.deepEqual(t.columns.map((c) => `${c.name}:${c.type}`), ['zip:TEXT', 'n:NUMBER']);
    assert.equal(db.getRowByPath('zips', 'a')?.zip, '02134');
    assert.throws(() => importCsv(db, 'a\n1\n', { name: 'c1', types: { b: 'TEXT' } }), /no such column/);
    assert.throws(() => importCsv(db, 'A b,a-b\n1,2\n', { name: 'c2' }), /would both be called "a_b"/);
  });
});

describe('HubDB: pull', () => {
  const api = (tables: Record<string, Record<string, unknown>>, rows: Record<string, unknown[]>) => async (path: string) => {
    if (path.startsWith('/cms/v3/hubdb/tables?')) return { results: Object.values(tables).map((t) => ({ id: t.id })) };
    const m = /^\/cms\/v3\/hubdb\/tables\/(\w+)(\/rows)?/.exec(path)!;
    return m[2] ? { results: rows[m[1]] ?? [] } : tables[m[1]];
  };
  test('pullAllTables copies every table with its ids', async () => {
    const db = new SqliteHubDb();
    const get = api(
      { 20: { id: '20', name: 'tags', columns: [{ name: 't', type: 'TEXT' }] }, 21: { id: '21', name: 'posts', columns: [{ name: 'tag', type: 'FOREIGN_ID', foreignTableId: '20' }] } },
      { 20: [{ id: '5', values: { t: 'red' } }], 21: [{ id: '9', values: { tag: [{ id: '5', type: 'foreignid' }] } }] },
    );
    const got = await pullAllTables(db, { get });
    assert.deepEqual(got.map((t) => t.id), [20, 21]);
    assert.equal((db.getRow(21, 9)?.tag as Array<{ t: string }>)[0].t, 'red');
  });
  test('a repeated page cursor stops the pull', async () => {
    const db = new SqliteHubDb();
    const get = async (path: string) => (path.includes('/rows')
      ? { results: [], paging: { next: { after: 'same' } } }
      : { id: '1', name: 'x', columns: [] });
    await assert.rejects(pullTable(db, 1, { get }), /same page cursor/);
    assert.equal(db.listTables().length, 0);
  });
});

describe('CLI and HubDB files', () => {
  const cli = join(import.meta.dirname, '..', 'src', 'cli', 'index.ts');
  const run = (args: string[], cwd: string) => spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' });
  test('query and render never create or write a database', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hublocal-'));
    const q = run(['hubdb', 'query', 't'], dir);
    assert.equal(q.status, 1);
    assert.match(q.stderr, /no database at/);
    assert.equal(existsSync(join(dir, 'hublocal.sqlite')), false);
    // The template exists, so render really gets as far as opening the database.
    spawnSync('sh', ['-c', `printf 'x' > ${JSON.stringify(join(dir, 'p.html'))}`]);
    const r = run(['render', 'p.html', '--db', 'other.txt'], dir);
    assert.equal(r.status, 1);
    assert.match(r.stderr, /no database at other\.txt/);
    assert.equal(existsSync(join(dir, 'other.txt')), false);
  });
  test('hubdb pull and import check --id and --name before doing anything', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hublocal-'));
    for (const args of [['hubdb', 'pull', 't', '--id', 'abc'], ['hubdb', 'pull', 't', '--id', '0'], ['hubdb', 'import', 'f.json', '--id', '1.5']]) {
      const r = spawnSync(process.execPath, [cli, ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, HUBSPOT_ACCESS_TOKEN: 'x' } });
      assert.equal(r.status, 1, args.join(' '));
      assert.match(r.stderr, /--id must be a positive whole number/);
    }
    const all = spawnSync(process.execPath, [cli, 'hubdb', 'pull', '--all', '--name', 'x'], { cwd: dir, encoding: 'utf8', env: { ...process.env, HUBSPOT_ACCESS_TOKEN: 'x' } });
    assert.equal(all.status, 1);
    assert.match(all.stderr, /only work when pulling a single table/);
    assert.equal(existsSync(join(dir, 'hublocal.sqlite')), false);
  });
  test('render opens an existing database read-only, and finds templates under --root', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hublocal-'));
    const db = new SqliteHubDb(join(dir, 'hublocal.sqlite'));
    db.createTable({ id: 3, name: 't', columns: [{ name: 'a', type: 'TEXT' }] });
    db.insertRows('t', [{ hs_id: 1, a: 'hello' }]);
    db.close();
    const before = statSync(join(dir, 'hublocal.sqlite')).mtimeMs;
    const theme = join(dir, 'theme', 'templates');
    spawnSync('mkdir', ['-p', theme]);
    spawnSync('sh', ['-c', `printf '{{ hubdb_table_row(3, 1).a }}' > ${JSON.stringify(join(theme, 'p.html'))}`]);
    const r = run(['render', 'templates/p.html', '--root', 'theme'], dir);
    assert.equal(r.stderr, '');
    assert.equal(r.stdout, 'hello');
    assert.equal(statSync(join(dir, 'hublocal.sqlite')).mtimeMs, before);
  });
  test('hubdb query prints tables that refer to each other', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hublocal-'));
    const db = new SqliteHubDb(join(dir, 'hublocal.sqlite'));
    db.createTable({ id: 10, name: 'people', columns: [{ name: 'boss', type: 'FOREIGN_ID', foreignTableId: 10 }] });
    db.insertRows('people', [{ hs_id: 1, boss: '2' }, { hs_id: 2, boss: '1' }]);
    db.close();
    const r = run(['hubdb', 'query', 'people'], dir);
    assert.equal(r.status, 0, r.stderr);
    const rows = JSON.parse(r.stdout);
    assert.equal(rows[0].boss[0].boss[0].hs_id, 1);
  });
});

describe('HubDB dates are read strictly', () => {
  test('imports accept ISO 8601 and epoch milliseconds only', () => {
    const db = new SqliteHubDb();
    db.createTable({ name: 'd', columns: [{ name: 'when', type: 'DATE' }] });
    db.insertRows('d', [{ hs_id: 1, when: '2026-01-02' }, { hs_id: 2, when: '2026-01-02T10:00:00+02:00' }, { hs_id: 5, when: '1796000000000' }]);
    assert.deepEqual([1, 2, 5].map((id) => db.getRow('d', id)!.when), [Date.UTC(2026, 0, 2), Date.UTC(2026, 0, 2, 8), 1796000000000]);
    db.insertRows('d', [{ hs_id: 6, when: '  ' }]);
    assert.equal(db.getRow('d', 6)!.when, null);
    for (const bad of ['12/3/26', 'Dec 3', '2026-01-02 10:30 PST', '2026-02-30', '2026-04-31 10:00Z', new Date(NaN)]) {
      assert.throws(() => db.insertRows('d', [{ hs_id: 9, when: bad }]), /DATE column "when" needs an ISO 8601 date/);
    }
  });

  test('SQL-style datetimes with a space and a zone still import', () => {
    const db = new SqliteHubDb();
    db.createTable({ name: 'd', columns: [{ name: 'at', type: 'DATETIME' }] });
    const vals = ['2026-01-02 10:30:00+00:00', '2026-01-02 10:30:00Z', '2026-01-02 10:30:00 UTC', '2026-01-02T11:30:00+0100', '2026-01-02 10:30:00+00', '2026-01-02 16:00:00+05:30'];
    db.insertRows('d', vals.map((at, i) => ({ hs_id: i + 1, at })));
    assert.deepEqual(vals.map((_, i) => db.getRow('d', i + 1)!.at), vals.map(() => Date.UTC(2026, 0, 2, 10, 30)));
  });
});
