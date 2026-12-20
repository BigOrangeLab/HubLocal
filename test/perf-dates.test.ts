// SPDX-License-Identifier: GPL-3.0-or-later
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { Environment } from '../src/index.ts';
import { lex } from '../src/core/lexer.ts';
import { parseDateString } from '../src/core/dates.ts';

const env = new Environment();
const r = (tpl: string, ctx: Record<string, unknown> = {}) => env.fromString(tpl).render(ctx);

/** Fails if fn takes longer than ms (generous: these inputs took seconds when quadratic). */
function fast(ms: number, fn: () => void) {
  const t = performance.now();
  fn();
  const took = performance.now() - t;
  assert.ok(took < ms, `took ${Math.round(took)} ms`);
}

describe('linear time on hostile input', () => {
  const N = 200_000;
  test('striptags with unclosed "<" and "<!--"', () => fast(500, () => {
    // Each "<" is text, escaped again as &lt; (f_striptags_unclosed).
    assert.equal(r('{{ s|striptags|length }}', { s: '<'.repeat(N) }), String(4 * N));
    r('{{ s|striptags }}', { s: '<!--'.repeat(N / 4) });
    r('{{ s|striptags }}', { s: `<${' '.repeat(N)}>` });
    r('{{ s|striptags }}', { s: '</div>'.repeat(N / 6) });
  }));
  test('striptags with unclosed tags, attributes and entity names', () => fast(500, () => {
    // A tag, comment or quoted attribute with no end runs to the end of the text.
    assert.equal(r('{{ s|striptags }}', { s: 'x' + '<a'.repeat(N / 2) }), 'x');
    assert.equal(r('{{ s|striptags }}', { s: 'x' + '</a'.repeat(N / 3) }), 'x');
    assert.equal(r('{{ s|striptags }}', { s: 'x' + '<!x'.repeat(N / 3) }), 'x');
    r('{{ s|striptags }}', { s: '<a b="'.repeat(N / 6) });
    r('{{ s|striptags }}', { s: '&'.repeat(N) + '&amp'.repeat(N / 4) + '&copyz'.repeat(N / 6) });
    r('{{ s|striptags }}', { s: ('&' + 'q'.repeat(10_000) + ' ').repeat(N / 10_000) });
    r('{{ s|striptags }}', { s: '<a ' + 'b=c '.repeat(N / 4) });
  }));
  test('truncatehtml and closehtml with unclosed "<"', () => fast(500, () => {
    r('{{ s|truncatehtml(10) }}', { s: '<'.repeat(N) });
    r('{{ s|closehtml }}', { s: '<a'.repeat(N / 2) });
  }));
  test('urlize with long runs of address characters', () => fast(500, () => {
    r('{{ s|urlize }}', { s: 'a'.repeat(N) });
    r('{{ s|urlize }}', { s: 'http://' + '.'.repeat(N) });
  }));
  test('lexing many lines, many tags, and long whitespace', () => fast(1000, () => {
    lex('x\n'.repeat(N) + '{{ 1 }}'.repeat(20_000));
    lex('{{ 1 }}'.repeat(50_000) + '{# x #}');
    lex(' '.repeat(N) + 'x{{- 1 }}');
  }));
});

describe('same results as before', () => {
  test('striptags', () => {
    // As Jinjava gives them (f_striptags_unclosed).
    assert.equal(r('{{ s|striptags }}', { s: 'a <b>bold</b> <!-- c --> d < e' }), 'a bold d &lt; e');
    assert.equal(r('{{ s|striptags }}', { s: 'x <!-- open <i>y</i>' }), 'x');
    assert.equal(r('{{ s|striptags }}', { s: 'a<b<c>d<!--e-->f<!--g' }), 'adf');
    assert.equal(r('{{ s|closehtml }}', { s: '<div><p>a<b>b</b> <x <y>' }), '<div><p>a<b>b</b> <x <y></x></p></div>');
  });
  test('truncatehtml tokens', () => {
    assert.equal(r('{{ s|truncatehtml(8) }}', { s: '<p>Hello <b>big world</b></p>' }), '<p>Hello <b>...</b></p>');
    // A "<" that doesn't start a tag is text, written back as &lt; (as HubSpot's jsoup does).
    assert.equal(r('{{ s|truncatehtml(3, breakword=true) }}', { s: 'a < b <i>cdef</i>' }), 'a &lt;...');
  });
  test('urlize emails and URLs', () => {
    assert.equal(r('{{ s|urlize|safe }}', { s: 'mail a.b+c@ex.com or www.x.org.' }), 'mail <a href="mailto:a.b+c@ex.com">a.b+c@ex.com</a> or <a href="http://www.x.org">www.x.org</a>.');
  });
  test('line numbers in warnings', () => {
    const res = env.fromString('a\nb\n{{ x|nope }}\n\n{{ y|nope }}').renderWithDetails({});
    assert.deepEqual(res.warnings.map((w) => w.line), [3, 5]);
  });
  test('lstrip_blocks only strips a line of spaces before the tag', () => {
    const e = new Environment({ lstripBlocks: true });
    assert.equal(e.fromString('a\n  {% if 1 %}x{% endif %}').render({}), 'a\nx');
    assert.equal(e.fromString('a  {% if 1 %}x{% endif %}').render({}), 'a  x');
    assert.equal(e.fromString('  {% if 1 %}x{% endif %}').render({}), 'x');
  });
});

describe('dates without a zone are UTC', () => {
  test('parseDateString', () => {
    assert.equal(parseDateString('2026-01-02'), Date.UTC(2026, 0, 2));
    assert.equal(parseDateString('2026-01-02T10:30'), Date.UTC(2026, 0, 2, 10, 30));
    assert.equal(parseDateString('2026-01-02 10:30:15.5'), Date.UTC(2026, 0, 2, 10, 30, 15, 500));
    assert.equal(parseDateString('2026-01-02T10:30:00+02:00'), Date.UTC(2026, 0, 2, 8, 30));
    assert.ok(Number.isNaN(parseDateString('nope')));
  });
  test('in another machine time zone, filters and HubDB read them as UTC', () => {
    const script = `
      import { Environment, SqliteHubDb } from './src/index.ts';
      const env = new Environment();
      const out = [env.fromString('{{ "2026-01-02T10:30"|unixtimestamp }}').render({})];
      const db = new SqliteHubDb();
      db.createTable({ name: 't', columns: [{ name: 'd', type: 'DATETIME' }] });
      db.insertRows('t', [{ hs_id: 1, d: '2026-01-02 10:30' }]);
      out.push(String(db.getRow('t', 1).d));
      out.push(String(db.getRows('t', 'd=' + Date.UTC(2026, 0, 2, 10, 30)).length));
      console.log(out.join(','));`;
    const res = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: new URL('..', import.meta.url), env: { ...process.env, TZ: 'America/Los_Angeles' }, encoding: 'utf8' });
    assert.equal(res.stderr, '');
    const ms = String(Date.UTC(2026, 0, 2, 10, 30));
    assert.equal(res.stdout.trim(), `${ms},${ms},1`);
  });
});
