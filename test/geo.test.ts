// SPDX-License-Identifier: GPL-3.0-or-later
//
// geo_distance outside HubDB queries (src/hubl/geo.ts), following the
// geo_distance_* cases in oracle/hubspot-cases.json.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SqliteHubDb, createHublEnvironment, MemoryLoader } from '../src/index.ts';
import { vincentyMeters } from '../src/hubl/geo.ts';

const render = (tpl: string) => {
  const db = new SqliteHubDb();
  db.createTable({ id: 1, name: 'places', columns: [{ name: 'place', type: 'LOCATION' }] });
  db.insertRows('places', [{ hs_id: 1, place: '42.36,-71.06' }, { hs_id: 2, place: null }]);
  const env = createHublEnvironment({ loader: new MemoryLoader({}), providers: { hubdb: db } });
  return env.fromString(`{% for r in hubdb_table_rows('places', 'orderBy=hs_id') %}${tpl};{% endfor %}`).renderWithDetails({});
};

test('vincentyMeters: the WGS84 distance HubSpot gives, to a few micrometers', () => {
  assert.ok(Math.abs(vincentyMeters(42.36, -71.06, 40.71, -74.0) - 306199.4046430629) < 1e-4);
  assert.equal(vincentyMeters(42.36, -71.06, 42.36, -71.06), 0);
});

test('|geo_distance measures from a HubDB location, in meters by default', () => {
  const r = render("{{ r.place|geo_distance(0, 0, 'FT')|round(3) }}|{{ r.place|geo_distance(0, 0, 'mi')|round(6) }}|{{ r.place|geo_distance('40.71', '-74.0', 'KM')|round(6) }}|{{ r.place|geo_distance(40.71, -74.0)|round(3) }}|{{ type(r.place|geo_distance(1, 2)) }}");
  assert.equal(r.output, '27767589.201|5259.011311|306.199405|306199.405|float;||||null;');
});

test('|geo_distance: unknown units give nothing; other values come back unchanged', () => {
  const r = render("{{ r.place|geo_distance(0, 0, 'NM') }}|{{ 5|geo_distance(1, 2) }}|{{ {'lat': 1}|geo_distance(1, 2) }}");
  assert.equal(r.output, '|5|{lat=1};|5|{lat=1};');
  assert.ok(r.warnings.some((w) => /unknown unit "NM"/.test(w.message)));
});

test('geo_distance() as a function: 0.0, or nothing', () => {
  const r = render("{{ geo_distance(r.place, 40.71, -74.0, 'MI') }}|{{ geo_distance(r.place, 40.71, -74.0) }}|{{ type(geo_distance(r.place, 0, 0, 'KM')) }}|{{ geo_distance(r.place, 5, 0, '') }}|{{ geo_distance(r.place, 0.0, 5, 'KM') }}");
  assert.equal(r.output, '0.0|||0.0|;||||;');
});

test('|geo_distance: strict coordinates, latitudes past the pole, and NaN', () => {
  const r = render("{{ r.place|geo_distance }}|{{ r.place|geo_distance(' 40 ', '0x10') }}|{{ r.place|geo_distance(91, 0)|round(3) }}|{{ r.place|geo_distance(1e300, 0) }}");
  assert.equal(r.output, '||5347386.288|NaN;|||;');
});

