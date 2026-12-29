import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import { SqliteHubDb, createHublEnvironment, importJson, importCsv, parseHubDbQuery, pullTable } from '../src/index.ts';

function seed(): SqliteHubDb {
  const db = new SqliteHubDb(':memory:');
  db.createTable({
    id: 500, name: 'offices', label: 'Offices',
    columns: [
      { name: 'city', type: 'TEXT' },
      { name: 'location', type: 'LOCATION' },
    ],
  });
  db.insertRows('offices', [
    { hs_id: 1, hs_name: 'Boston HQ', city: 'Boston', location: { lat: 42.3601, long: -71.0589 } },
    { hs_id: 2, hs_name: 'Dublin', city: 'Dublin', location: '53.3498,-6.2603' },
  ]);
  db.createTable({
    name: 'team', label: 'Team', useForPages: true,
    columns: [
      { name: 'full_name', type: 'TEXT' },
      { name: 'title', type: 'TEXT' },
      { name: 'bio', type: 'RICHTEXT' },
      { name: 'years', type: 'NUMBER' },
      { name: 'active', type: 'BOOLEAN' },
      { name: 'started', type: 'DATE' },
      { name: 'dept', type: 'SELECT', options: ['Engineering', 'Sales', 'Design'] },
      { name: 'skills', type: 'MULTISELECT', options: ['js', 'java', 'css', 'sql'] },
      { name: 'photo', type: 'IMAGE' },
      { name: 'office', type: 'FOREIGN_ID', foreignTable: 'offices' },
    ],
  });
  db.insertRows('team', [
    { path: 'ada', name: 'Ada', values: { full_name: 'Ada Lovelace', title: 'Principal Engineer', years: 12, active: true, started: '2014-03-01', dept: 'Engineering', skills: ['js', 'sql'], photo: 'https://example.com/ada.jpg', office: [1] } },
    { path: 'grace', name: 'Grace', values: { full_name: 'Grace Hopper', title: 'Engineering Manager', years: 20, active: true, started: '2006-07-15', dept: 'Engineering', skills: ['java', 'sql'], office: [2] } },
    { path: 'don', name: 'Don', values: { full_name: 'Don Draper', title: 'Sales Lead', years: 8, active: false, started: '2018-01-10', dept: 'Sales', skills: ['css'], office: [1] } },
    { path: 'paula', name: 'Paula', values: { full_name: 'Paula Scher', title: 'Design Director', years: 30, active: true, started: '1994-05-20', dept: { name: 'Design' }, skills: 'css,js' } },
  ]);
  return db;
}

describe('query parser', () => {
  test('filters, ordering and paging', () => {
    const q = parseHubDbQuery('&dept__eq=Sales&years__gte=5&orderBy=-years&orderBy=full_name&limit=5&offset=10');
    assert.deepEqual(q.filters, [
      { column: 'dept', op: 'eq', value: 'Sales', geo: undefined },
      { column: 'years', op: 'gte', value: '5', geo: undefined },
    ]);
    assert.deepEqual(q.orderBy.map((o) => [o.column, o.desc]), [['years', true], ['full_name', false]]);
    assert.equal(q.limit, 5);
    assert.equal(q.offset, 10);
  });
  test('plain column=value means eq', () => assert.equal(parseHubDbQuery('title=x').filters[0].op, 'eq'));
  test('geo_distance', () => {
    const q = parseHubDbQuery('geo_distance(location,42.36,-71.05,mi)__lt=10&orderBy=geo_distance(location,42.36,-71.05,mi)');
    assert.deepEqual(q.filters[0].geo, { column: 'location', lat: 42.36, lon: -71.05, unit: 'MI' });
    assert.equal(q.orderBy[0].geo?.column, 'location');
  });
});

describe('SQLite HubDB provider', () => {
  let db: SqliteHubDb;
  before(() => { db = seed(); });
  const names = (q: string) => db.getRows('team', q).map((r) => r.hs_name);

  test('table metadata', () => {
    const t = db.getTable('team')!;
    assert.equal(t.rowCount, 4);
    assert.equal(t.columns.find((c) => c.name === 'dept')!.options!.length, 3);
    assert.equal(db.getTable(t.id)!.name, 'team');
  });
  test('all rows in insert order', () => assert.deepEqual(names(''), ['Ada', 'Grace', 'Don', 'Paula']));
  test('text operators', () => {
    assert.deepEqual(names('title__contains=Engineer'), ['Ada', 'Grace']);
    assert.deepEqual(names('title__contains=engineer'), []);
    assert.deepEqual(names('title__icontains=engineer'), ['Ada', 'Grace']);
    assert.deepEqual(names('full_name__startswith=G'), ['Grace']);
    // like is a plain, case-sensitive "contains" on HubSpot: % and _ aren't wildcards.
    assert.deepEqual(names('title__like=Engineer'), ['Ada', 'Grace']);
    assert.deepEqual(names('title__like=engineer'), []);
    assert.deepEqual(names('full_name__like=%25er'), []);
    assert.deepEqual(names('title__not_like=Engineer'), ['Don', 'Paula']);
    // in and nin don't work on text, and a badly encoded % empties the result.
    assert.throws(() => names('title__in=Sales Lead'), /only works on NUMBER, SELECT and MULTISELECT/);
    assert.throws(() => names('title__ne=100%&limit=5'), /isn't a valid URL escape/);
    assert.deepEqual(names('title__ne=Sales Lead'), ['Ada', 'Grace', 'Paula']);
  });
  test('number operators', () => {
    assert.deepEqual(names('years__gt=10&orderBy=-years'), ['Paula', 'Grace', 'Ada']);
    assert.deepEqual(names('years__gte=8&years__lte=12'), ['Ada', 'Don']);
    // HubSpot has no range operator: the suffix makes an unknown column.
    assert.throws(() => names('years__range=8,12'), /no "range" operator/);
    assert.deepEqual(names('years__in=8,30'), ['Don', 'Paula']);
  });
  test('boolean and date', () => {
    assert.deepEqual(names('active=false'), ['Don']);
    assert.deepEqual(names(`started__gte=${Date.UTC(2010, 0, 1)}`), ['Ada', 'Don']);
    // HubSpot's date filters only take epoch milliseconds (hd_date_* cases).
    assert.throws(() => names('started__gte=2010-01-01'), /milliseconds since 1970/);
  });
  test('select columns match by name or id', () => {
    assert.deepEqual(names('dept=Engineering'), ['Ada', 'Grace']);
    assert.deepEqual(names('dept__in=Sales,Design'), ['Don', 'Paula']);
    assert.deepEqual(names('dept__nin=Engineering'), ['Don', 'Paula']);
    assert.deepEqual(names('years__neq=8'), names('years__ne=8'));
    assert.throws(() => names('dept__not_in=Engineering'), /use "nin"/);
    assert.deepEqual(names('dept=2'), ['Don']);
  });
  test('multiselect columns', () => {
    assert.deepEqual(names('skills__in=java,css'), ['Grace', 'Don', 'Paula']);
    assert.deepEqual(names('skills__contains=js,sql'), ['Ada']);
    // nin and ne compare the cell's whole value: Ada has sql and more, so she stays.
    assert.ok(names('skills__nin=sql').includes('Ada'));
    assert.ok(names('skills__ne=sql').includes('Ada'));
    // An option that doesn't exist empties the result, even beside ones that do.
    assert.throws(() => names('skills__in=sql,nope'), /"nope" isn't an option of column "skills"/);
    assert.throws(() => names('dept__ne=nope'), /isn't an option/);
  });
  test('null checks', () => {
    assert.deepEqual(names('photo__not_null='), ['Ada']);
    assert.deepEqual(names('office__is_null='), ['Paula']);
    assert.deepEqual(names('bio__is_null='), ['Ada', 'Grace', 'Don', 'Paula']);
  });
  test('order by select and text', () => {
    assert.deepEqual(names('orderBy=dept&orderBy=-full_name'), ['Paula', 'Grace', 'Ada', 'Don']);
  });
  test('limit and offset', () => assert.deepEqual(names('limit=2&offset=1'), ['Grace', 'Don']));
  test('decoded values', () => {
    const ada = db.getRowByPath('team', 'ada')!;
    assert.equal(ada.active, true);
    assert.equal(ada.years, 12);
    assert.equal(ada.started, Date.UTC(2014, 2, 1));
    assert.equal((ada.dept as { name: string }).name, 'Engineering');
    assert.deepEqual((ada.skills as Array<{ name: string }>).map((s) => s.name), ['js', 'sql']);
    assert.equal((ada.photo as { url: string }).url, 'https://example.com/ada.jpg');
  });
  test('foreign ids resolve to rows', () => {
    const ada = db.getRowByPath('team', 'ada')!;
    const office = (ada.office as Array<{ city: string; location: { lat: number; lon: number } }>)[0];
    assert.equal(office.city, 'Boston');
    assert.equal(office.location.lon, -71.0589);
  });
  test('geo_distance filter and sort', () => {
    const near = db.getRows('offices', 'geo_distance(location,42.35,-71.06,MI)__lt=50');
    assert.deepEqual(near.map((r) => r.city), ['Boston']);
    const sorted = db.getRows('offices', 'orderBy=geo_distance(location,53.0,-6.0,KM)');
    assert.deepEqual(sorted.map((r) => r.city), ['Dublin', 'Boston']);
  });
  test('unknown column is an error', () => assert.throws(() => db.getRows('team', 'nope=1'), /Column "nope" does not exist/));
  test('SQL injection attempts are just values', () => {
    assert.deepEqual(names("full_name=x' OR '1'='1"), []);
    assert.throws(() => db.getRows('team', 'orderBy=full_name;DROP TABLE hubdb_tables'), /does not exist/);
    assert.equal(db.getTable('team')!.rowCount, 4);
  });
});

describe('HubL functions', () => {
  const db = seed();
  const env = createHublEnvironment({ providers: { hubdb: db } });
  const r = (src: string) => env.renderString(src);

  test('hubdb_table_rows loop', () => {
    assert.equal(
      r('{% for row in hubdb_table_rows("team", "dept=Engineering&orderBy=-years") %}{{ row.hs_name }}:{{ row.dept.name }}:{{ row.years }};{% endfor %}'),
      'Grace:Engineering:20;Ada:Engineering:12;',
    );
  });
  test('IMAGE values print as HubSpot\'s Image object and keep the file id', () => {
    const db2 = new SqliteHubDb(':memory:');
    db2.createTable({ name: 'pics', label: 'Pics', columns: [{ name: 'img', type: 'IMAGE' }] });
    db2.insertRows('pics', [
      { path: 'a', values: { img: { url: 'https://example.com/a.jpg', width: 710, height: 442, altText: 'It\'s a "card"', fileId: 1234567890123, type: 'image' } } },
      { path: 'b', values: { img: 'https://example.com/b.png' } },
    ]);
    const env2 = createHublEnvironment({ providers: { hubdb: db2 } });
    const out = (t: string) => env2.fromString(t).render();
    assert.equal(out('{% for r in hubdb_table_rows("pics") %}[{{ r.img }}]{% endfor %}'),
      '[Image{width=710,height=442,url=\'https://example.com/a.jpg\',altText=\'It\'s a "card"\',fileId=1234567890123}]'
      + '[Image{width=null,height=null,url=\'https://example.com/b.png\',altText=\'\',fileId=null}]');
    assert.equal(out('{% set r = hubdb_table_rows("pics")[0] %}{{ r.img.url }}|{{ r.img.width }}|{{ r.img.altText }}|{{ r.img.fileId }}|{{ r.img.type }}'),
      'https://example.com/a.jpg|710|It\'s a "card"|1234567890123|image');
  });
  test('table by id works too', () => {
    const id = db.getTable('team')!.id;
    assert.equal(r(`{{ hubdb_table_rows(${id})|length }}`), '4');
  });
  test('hubdb_table_row and foreign rows', () => {
    const id = db.getRowByPath('team', 'grace')!.hs_id;
    assert.equal(r(`{% set row = hubdb_table_row("team", ${id}) %}{{ row.full_name }} @ {{ row.office[0].city }}`), 'Grace Hopper @ Dublin');
  });
  test('hubdb_table and hubdb_table_column', () => {
    assert.equal(r('{% set t = hubdb_table("team") %}{{ t.label }} {{ t.row_count }} {{ t.columns|map(attribute="name")|join(",") }}'), 'Team 4 full_name,title,bio,years,active,started,dept,skills,photo,office');
    assert.equal(r('{% set c = hubdb_table_column("team", "dept") %}{{ c.type }} {{ c.options|map(attribute="name")|join("/") }} {{ c.getOptionByName("Sales").id }}'), 'SELECT Engineering/Sales/Design 2');
  });
  test('filters compose with HubDB data', () => {
    assert.equal(r('{{ hubdb_table_rows("team")|selectattr("active")|map(attribute="hs_name")|join(", ") }}'), 'Ada, Grace, Paula');
    assert.equal(r('{{ hubdb_table_rows("team")|sum(attribute="years") }}'), '70');
  });
  test('bad queries warn and return no rows', () => {
    const res = env.fromString('[{{ hubdb_table_rows("team", "nope=1")|length }}][{{ hubdb_table_rows("missing")|length }}]').renderWithDetails();
    assert.equal(res.output, '[0][0]');
    assert.equal(res.warnings.length, 2);
    assert.match(res.warnings[0].message, /Column "nope"/);
  });
  test('values look the way HubSpot presents them', () => {
    const row = '{% set r = hubdb_table_row("team", ' + db.getRowByPath('team', 'ada')!.hs_id + ') %}';
    // BOOLEAN is 1/0, a SELECT option prints like HubSpot's Java object.
    assert.equal(r(row + '{{ r.active }}|{{ r.dept }}|{{ r.dept.type }}|{{ r.hs_child_table_id }}'), "1|{id=1, name='Engineering', order=0, label='Engineering'}|option|0");
    assert.equal(r(row + '{{ r.office[0].location }}|{{ r.office[0].location.long }}|{{ r.office[0].location.type }}'), '{lat=42.3601, lon=-71.0589}||location');
    assert.equal(r('{% set p = hubdb_table_rows("team", "orderBy=hs_id")[3] %}[{{ p.office }}][{{ p.office is none }}][{{ p.bio is defined }}]'), '[[]][false][false]');
  });
  test('an empty MULTISELECT is none', () => {
    const d = new SqliteHubDb(':memory:');
    d.createTable({ name: 't', columns: [{ name: 'm', type: 'MULTISELECT', options: ['a'] }] });
    d.insertRows('t', [{ values: {} }]);
    const e = createHublEnvironment({ providers: { hubdb: d } });
    assert.equal(e.renderString('{% set r = hubdb_table_rows("t")[0] %}[{{ r.m }}][{{ r.m is none }}]'), '[][true]');
  });
  test('a missing table returns nothing; a missing row returns an empty, truthy row', () => {
    const res = env.fromString('[{{ hubdb_table_rows("missing") }}]').renderWithDetails();
    assert.equal(res.output, '[]');
    assert.match(res.warnings[0].message, /does not exist/);
    const row = env.fromString('{% set x = hubdb_table_row("team", 999) %}{{ x }}|{{ x.hs_id }}|{% if x %}truthy{% endif %}').renderWithDetails();
    assert.equal(row.output, '{id=0}|0|truthy');
    assert.match(row.warnings[0].message, /test row.hs_id/);
  });
  test('warns once per function past HubSpot\'s 10-calls-per-page HubDB limit (#119)', () => {
    const calls = (fn: string, n: number) => `{% for i in range(${n}) %}{% set x = ${fn} %}{% endfor %}`;
    const ok = env.fromString(calls('hubdb_table_row("team", 1)', 10) + calls('hubdb_table("team")', 10)).renderWithDetails();
    assert.deepEqual(ok.warnings.filter((w) => /calls per page/.test(w.message)), []);
    const over = env.fromString(calls('hubdb_table_rows("team")', 5) + '\n' + calls('hubdb_table_rows("team")', 20) + calls('hubdb_table("team")', 3)).renderWithDetails();
    const limit = over.warnings.filter((w) => /calls per page/.test(w.message));
    assert.equal(limit.length, 1);
    assert.match(limit[0].message, /^hubdb_table_rows: call 11 on this page/);
    assert.equal(limit[0].line, 2);
  });
  test('no provider configured', () => {
    const res = createHublEnvironment().fromString('{{ hubdb_table_rows("team")|length }}').renderWithDetails();
    assert.equal(res.output, '0');
    assert.match(res.warnings[0].message, /no HubDB data source/);
  });
});

describe('importers', () => {
  test('HubDB v3 API rows import, ignoring row metadata', () => {
    const db = new SqliteHubDb();
    importJson(db, {
      id: '42', name: 'tags', columns: [{ name: 'title', type: 'TEXT' }],
      rows: [{ id: '7', path: null, name: null, values: { title: 'Red' }, isSoftEditable: false, childTableId: '0' }],
    });
    assert.equal(db.getRow(42, 7)!.title, 'Red');
  });
  test('hs hubdb fetch JSON shape', () => {
    const db = new SqliteHubDb();
    importJson(db, {
      name: 'events', label: 'Events', useForPages: true,
      columns: [{ name: 'title', label: 'Title', type: 'TEXT' }, { name: 'kind', label: 'Kind', type: 'SELECT', options: [{ id: '7', name: 'webinar', type: 'option' }] }],
      rows: [{ path: 'launch', name: 'Launch', values: { title: 'Launch party', kind: { id: '7', name: 'webinar', type: 'option' } } }],
    });
    const row = db.getRowByPath('events', 'LAUNCH')!;
    assert.equal(row.title, 'Launch party');
    assert.equal((row.kind as { id: string }).id, '7');
  });
  test('CSV with type inference', () => {
    const db = new SqliteHubDb();
    const t = importCsv(db, 'hs_path,Name,Price,On Sale,Category\nwidget,"Widget, large",9.99,true,Tools\ngadget,Gadget,20,false,Toys\n', { name: 'products', types: { Category: 'SELECT' } });
    assert.deepEqual(t.columns.map((c) => `${c.name}:${c.type}`), ['name:TEXT', 'price:NUMBER', 'on_sale:BOOLEAN', 'category:SELECT']);
    assert.equal(db.getRows('products', 'price__lt=10')[0].name, 'Widget, large');
    assert.equal(db.getRows('products', 'category=Toys')[0].hs_path, 'gadget');
  });
  test('pullTable pages through the API (mocked fetch)', async () => {
    const db = new SqliteHubDb();
    const calls: string[] = [];
    const fakeFetch = (async (url: string) => {
      calls.push(url);
      const body = url.includes('/rows')
        ? url.includes('after=2')
          ? { results: [{ id: '3', path: 'c', values: { n: 3 } }] }
          : { results: [{ id: '1', path: 'a', values: { n: 1 } }, { id: '2', path: 'b', values: { n: 2 } }], paging: { next: { after: '2' } } }
        : { id: '9001', name: 'nums', label: 'Nums', columns: [{ id: '1', name: 'n', label: 'N', type: 'NUMBER' }] };
      return new Response(JSON.stringify(body), { status: 200 });
    }) as typeof fetch;
    const t = await pullTable(db, 'nums', { token: 'test', fetch: fakeFetch });
    assert.equal(t.id, 9001);
    assert.equal(t.rowCount, 3);
    assert.equal(calls.length, 3);
    assert.deepEqual(db.getRows('nums', 'orderBy=-n').map((r) => r.n), [3, 2, 1]);
  });
});
