// SPDX-License-Identifier: GPL-3.0-or-later
//
// Loop scope and unpacking, none in inner scopes, and the split and case
// filters. The for_*, split_* and f_case_* oracle cases check the same on
// Jinjava and a HubSpot portal.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHublEnvironment, MemoryLoader } from '../src/index.ts';

const details = (t: string, vars: Record<string, unknown> = {}) =>
  createHublEnvironment({ loader: new MemoryLoader({ t }) }).getTemplate('t').renderWithDetails(vars);
const r = (t: string, vars?: Record<string, unknown>) => details(t, vars).output;

describe('set in a for body (#140)', () => {
  test('is kept for the next pass', () => {
    assert.equal(r("{% set out = [] %}{% for p in ['A','B','C'] %}{% if loop.first %}{% set c = 'first' %}{% else %}{% do out.append(c ~ '>' ~ p) %}{% set c = p %}{% endif %}{% endfor %}{{ out|join(',') }}"), 'first>B,B>C');
    assert.equal(r('{% for x in [1,2] %}[{{ acc }}]{% set acc %}{{ acc }}{{ x }}{% endset %}{% endfor %}'), '[][1]');
  });
  test('is gone after the loop, and never changes the outer variable', () => {
    assert.equal(r('{% set n = 0 %}{% for x in [5,6,7] %}{% set n = n + 1 %}{{ n }}{% endfor %}[{{ n }}][{{ x }}]'), '123[0][]');
  });
  test('an inner loop starts afresh on each outer pass', () => {
    assert.equal(r("{% for a in [1,2] %}{% for b in ['x','y'] %}[{{ i }}]{% set i = a ~ b %}{% endfor %}{% endfor %}"), '[][1x][][2x]');
  });
  test('the loop object is one object, updated on each pass', () => {
    assert.equal(r('{% for x in [1,2] %}{% if loop.first %}{% set l = loop %}{% endif %}{{ l.index }}{% endfor %}'), '12');
  });
});

describe('unpacking', () => {
  test('a list with too few values blanks the page, or just the macro call', () => {
    const d = details('A{% for a, b in [[1,2],[1]] %}{{ a }}{% endfor %}B');
    assert.equal(d.output, '');
    assert.match(d.warnings[0].message, /"for a, b" got an item with only 1 value\. HubSpot renders nothing/);
    assert.equal(r('{% macro m() %}x{% for a, b in [[1]] %}{% endfor %}{% endmacro %}A{{ m() }}B'), 'AB');
  });
  test('an item that is not a list keeps the last values, with a warning', () => {
    const d = details("{% for a, b in [['a','b'],7] %}[{{ a }}{{ b }}]{% endfor %}");
    assert.equal(d.output, '[ab][ab]');
    assert.match(d.warnings[0].message, /Cannot unpack number/);
  });
});

describe('none', () => {
  test('in an inner scope does not hide the outer value', () => {
    assert.equal(r("{% set n = 'o' %}{% for x in [1] %}{% set n = none %}[{{ n }}]{% endfor %}"), '[o]');
    assert.equal(r("{% macro m(a) %}[{{ a }}]{% endmacro %}{% set a = 'o' %}{{ m(none) }}{{ m('') }}"), '[o][]');
    assert.equal(r('{% set n = none %}[{{ n }}][{{ n is none }}]'), '[][true]');
  });
  test('does not hide a function', () => assert.equal(r("{% set range = none %}{{ range(3)|join(',') }}"), '0,1,2'));
  test('as a loop item prints null once the variable has had a value, with a warning', () => {
    const d = details('{% for x in [none, 1, none] %}[{{ x }}{% if x %}!{% endif %}]{% endfor %}');
    assert.equal(d.output, '[][1!][null!]');
    assert.equal(d.warnings.length, 1);
    assert.match(d.warnings[0].message, /reject\('none'\)/);
    assert.equal(r("{% for x in [1, none, 2]|reject('none') %}{{ x }}{% endfor %}"), '12');
  });
});

describe('split', () => {
  test('with a limit keeps the rest as written', () => {
    assert.equal(r("{{ ('x a=\"1\"] <p>rest] more</p>'|split(']', 2))[1] }}"), '<p>rest] more</p>');
    assert.equal(r("{{ ',a,,b , c,'|split(',', 2)|join('|') }}"), 'a|b , c,');
  });
  test('without a separator splits on any whitespace', () => {
    assert.equal(r("{{ s|split|join('|') }}", { s: 'a\tb\nc  d' }), 'a|b|c|d');
    assert.equal(r("{{ s|split(' ')|length }}", { s: 'a\tb c' }), '2');
  });
  test('an empty separator renders nothing', () => assert.equal(r("A{{ 'ab'|split('')|join('|') }}B"), 'AB'));
});

describe('case filters', () => {
  test('leave non-strings alone', () => assert.equal(r("{{ true|upper }}{{ ['aB']|upper }}{{ ['aB']|lower|length }}"), 'true[aB]1'));
  test('title starts words only after whitespace', () => {
    assert.equal(r("{{ 'smith-jones (3rd) HI'|title }}"), 'Smith-jones (3Rd) Hi');
  });
  test('title is quick on long text', () => assert.equal(r('{{ s|title|length }}', { s: 'ab '.repeat(50_000) }), '150000'));
});
