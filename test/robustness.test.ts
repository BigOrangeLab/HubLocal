// SPDX-License-Identifier: GPL-3.0-or-later
//
// Rendering never stops for an expression-level problem: whatever a template
// or its data does, the render finishes with warnings.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { Environment, MemoryLoader } from '../src/index.ts';

const env = new Environment();
const render = (src: string, vars: Record<string, unknown> = {}) => env.fromString(src).renderWithDetails(vars);

describe('filter and test errors become warnings', () => {
  for (const src of [
    '{{ "a\nb"|indent(1e9) }}', '{{ "a"|center(2000000000) }}', '{{ [1]|batch(2000000000) }}',
    '{{ [1,2,3]|slice(0) }}', '{{ none|format_number("(") }}', '{{ 1e400|datetimeformat }}',
    '{{ none|plus_time(9999999999) }}',
  ]) {
    test(src, () => {
      const res = render(`before${src}after`);
      assert.equal(res.output, 'beforeafter');
      assert.equal(res.warnings.length, 1);
    });
  }
  test('inside a macro, only the failing expression is lost', () => {
    assert.equal(render('{% macro m() %}before{{ "a\nb"|indent(1e9) }}after{% endmacro %}[{{ m() }}]').output, '[beforeafter]');
  });
});

describe('inputs Java handles gracefully are handled the same way', () => {
  test('wordwrap with a width below 1 wraps at 1 instead of looping', () => {
    assert.equal(render('{{ "ab cd"|wordwrap(0) }}').output, 'a\nb\nc\nd');
  });
  test('wordwrap and center use their default width when it is not a whole int', () => {
    assert.equal(render('{{ "ab"|wordwrap(none) }}|{{ "ab cd ef"|wordwrap(2.5) }}').output, 'ab|ab cd ef');
    assert.equal(render('[{{ "ab"|center(9999999999) }}][{{ none|center(9) }}]').output, `[${' '.repeat(39)}ab${' '.repeat(39)}][]`);
  });
  test('slice and batch read their size as Java does', () => {
    const res = render("{{ [1,2,3]|slice(200000) }}|{{ [1,2,3,4,5]|slice(2.5) }}|{{ ([1,2,3]|slice(2000,'x'))[0]|length }}");
    assert.equal(res.output, '[[1, 2, 3]]|[[1, 2, 3], [4, 5]]|1000');
    assert.equal(res.warnings.length, 2);
    assert.equal(render("[{{ '('|batch(9999999999) }}][{{ [1,2,3]|batch(-1) }}][{{ [1,2,3]|batch(2.5) }}]").output, '[[]][[[1, 2, 3]]][[]]');
  });
  test('round keeps the digits BigDecimal would', () => {
    assert.equal(render('{{ 1.0000000000000002|round(16) }}|{{ 0.00012345678901234567|round(18) }}|{{ 0.1|round(2.5) }}').output, '1.0000000000000002|0.000123456789012346|0');
  });
  test('unescape_html leaves an entity too large for a Java int as written', () => {
    assert.equal(render("{{ '&#99999999999;x'|unescape_html }}").output, '&#99999999999;x');
  });
  test('round past 15 places pads with zeros, as BigDecimal does', () => assert.equal(render('{{ 0.1|round(20) }}').output, '0.10000000000000000000'));
  test('indent with a negative width indents by nothing', () => assert.equal(render('{{ "a\nb"|indent(-1, true) }}').output, 'a\nb'));
  test('round keeps a large scale', () => assert.equal(render('{{ 5|round(120) }}').output, '5.' + '0'.repeat(120)));
  test('an invalid numeric entity fails the expression, as in Jinjava', () => {
    const res = render('[{{ "&#99999999;|&#65;"|unescape_html }}][{{ "&#65;"|unescape_html }}]');
    assert.equal(res.output, '[][A]');
    assert.match(res.warnings[0].message, /not a valid character reference/);
  });
  test('urlencode writes a lone surrogate as "?" (Java URLEncoder)', () => {
    assert.equal(render('{{ s|urlencode }}|{{ s|escape_url }}', { s: '\uD83Dx' }).output, '%3Fx|');
  });
});

describe('cyclic and deeply nested values', () => {
  test('a list or dict that contains itself prints like Java', () => {
    assert.equal(render('{% set l = [1] %}{% do l.append(l) %}{{ l }}').output, '[1, (this Collection)]');
    assert.equal(render('{% set d = {} %}{% do d.update({"me": d}) %}{{ d }}').output, '{me=(this Map)}');
  });
  test('comparing, tojson and pprint on cyclic values warn instead of overflowing', () => {
    const res = render('{% set l = [1] %}{% do l.append(l) %}[{{ l == l }}][{{ l|tojson }}]');
    assert.equal(res.output, '[true][]');
    assert.match(res.warnings[0].message, /tojson/);
  });
  test('absurdly deep data aborts the expression', () => {
    let deep: unknown[] = [];
    for (let i = 0; i < 20000; i++) deep = [deep];
    const res = render('a{{ d }}b', { d: deep });
    assert.equal(res.output, 'ab');
    assert.match(res.warnings[0].message, /nested/);
  });
  test('a string that renders itself stops at the depth limit', () => {
    const res = render('{% set s = "{{ s|render }}" %}[{{ s|render }}]');
    assert.equal(res.output, '[]');
    assert.match(res.warnings[0].message, /Maximum render depth/);
  });
});

describe('lexer errors are expression-level', () => {
  for (const [src, out] of [
    ['{{ a @ b }} after', ' after'],
    ['{{ “hi” }} after', ' after'],
    ['{% if a & b %}x{% endif %} after', ' after'],
    ['{% for x in [1] @ %}{{ x }}{% endfor %}after', 'after'],
  ] as const) {
    test(src, () => {
      const res = render(src);
      assert.equal(res.output, out);
      assert.match(res.warnings[0].message, /Unexpected character/);
    });
  }
  test('a bad argument to an extension tag still renders the tag', () => {
    const e = new Environment();
    e.addTag('mod', { hasBody: false, render: () => 'M' });
    const res = e.fromString('{% mod "a" label= %}after').renderWithDetails();
    assert.equal(res.output, 'Mafter');
    assert.equal(res.warnings.length, 1);
  });
});

describe('page-fatal errors blank the page however the template is reached', () => {
  const e = new Environment({ loader: new MemoryLoader({ 'bad.html': '{% set a, b = [1] %}BAD' }) });
  for (const src of [
    'A{% include "bad.html" %}Z',
    'A{% macro m() %}{% include "bad.html" %}{% endmacro %}{{ m() }}Z',
    'A{{ "{% set a, b = [1] %}X"|render }}Z',
  ]) {
    test(src, () => {
      const res = e.fromString(src).renderWithDetails();
      assert.equal(res.output, '');
      assert.match(res.warnings[0].message, /renders nothing at all/);
    });
  }
});

describe('error locations', () => {
  const files = { 'w.html': 'ok\n{{ 1 < x < 5 }}' };
  test('a syntax error that becomes a warning names its place once', () => {
    const res = new Environment({ loader: new MemoryLoader(files) }).getTemplate('w.html').renderWithDetails({});
    assert.equal(res.warnings[0].message, 'Chained comparisons (a < b < c) are not supported by HubL; use "and"');
    assert.equal(res.warnings[0].line, 2);
  });
  test('under strict, the error names its place once', () => {
    const env = new Environment({ loader: new MemoryLoader(files), strict: true });
    assert.throws(() => env.getTemplate('w.html').render({}), (e: Error) => {
      assert.equal(e.message, 'Chained comparisons (a < b < c) are not supported by HubL; use "and" (w.html:2)');
      return true;
    });
  });
});
