// SPDX-License-Identifier: GPL-3.0-or-later
//
// The oracle's JSON files are edited by hand and merged often. JSON.parse
// keeps the last of two equal keys without a word, so a bad merge can fuse
// two cases into one object and silently drop the first. These checks catch
// that, and case names that only differ in case (they collide as file names
// when cases are rendered on a portal).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

/** The repository root, so the tests work from any directory. */
const ROOT = fileURLToPath(new URL('..', import.meta.url));

/** Every JSON file under oracle/ (cases, results, known differences, portal fixtures), except Maven's build output. */
function oracleJson(dir = join(ROOT, 'oracle')): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name);
    if (e.isDirectory()) return e.name === 'target' ? [] : oracleJson(full);
    return e.name.endsWith('.json') ? [full] : [];
  });
}
const FILES = oracleJson();

/** Each object in the JSON text that repeats a key: the key, and the object's "name" if it has one. */
function duplicateKeys(src: string): string[] {
  const found: string[] = [];
  let i = 0;
  const ws = () => { while (/\s/.test(src[i] ?? '')) i++; };
  const str = (): string => {
    const start = i++;
    while (src[i] !== '"') i += src[i] === '\\' ? 2 : 1;
    i++;
    return JSON.parse(src.slice(start, i)) as string;
  };
  const value = (): unknown => {
    ws();
    const c = src[i];
    if (c === '{') {
      i++;
      const keys = new Set<string>();
      let name: unknown;
      ws();
      if (src[i] === '}') { i++; return {}; }
      for (;;) {
        ws();
        const k = str();
        ws(); i++; // :
        const v = value();
        if (k === 'name') name = v;
        if (keys.has(k)) found.push(`"${k}" in ${typeof name === 'string' ? `"${name}"` : 'an object'}`);
        keys.add(k);
        ws();
        if (src[i++] === '}') return {};
      }
    }
    if (c === '[') {
      i++;
      ws();
      if (src[i] === ']') { i++; return []; }
      for (;;) { value(); ws(); if (src[i++] === ']') return []; }
    }
    if (c === '"') return str();
    const m = /^(?:-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)/.exec(src.slice(i));
    if (!m) throw new Error(`unexpected ${JSON.stringify(c)} at ${i}`);
    i += m[0].length;
    return m[0];
  };
  value();
  return found;
}

test('the oracle files are found', () => {
  for (const f of ['oracle/cases.json', 'oracle/hubspot-cases.json', 'oracle/hubspot/crm.json']) assert.ok(FILES.includes(join(ROOT, f)), f);
});

for (const f of FILES) {
  test(`${relative(ROOT, f)}: no object repeats a key`, () => {
    const src = readFileSync(f, 'utf8');
    JSON.parse(src);
    assert.deepEqual(duplicateKeys(src), []);
  });
}

for (const f of ['oracle/cases.json', 'oracle/hubspot-cases.json']) {
  test(`${f}: case names are unique, ignoring case`, () => {
    const seen = new Map<string, string>();
    const clashes: string[] = [];
    for (const c of JSON.parse(readFileSync(join(ROOT, f), 'utf8')) as Array<{ name: string }>) {
      const k = c.name.toLowerCase();
      if (seen.has(k)) clashes.push(`${seen.get(k)} / ${c.name}`);
      seen.set(k, c.name);
    }
    assert.deepEqual(clashes, []);
  });
}

test('duplicateKeys finds a fused object', () => {
  assert.deepEqual(duplicateKeys('[{"name": "a", "t": 1, "name": "b", "t": "x\\"y"}, {"name": "c"}]'), ['"name" in "b"', '"t" in "b"']);
  assert.deepEqual(duplicateKeys('{"a": [1, {"b": {}}], "c": "}"}'), []);
});
