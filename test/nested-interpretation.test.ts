// SPDX-License-Identifier: GPL-3.0-or-later
//
// Nested interpretation: text printed by {{ }} that contains "{{" or "{%" is
// rendered again, as Jinjava does (the nested_* cases in oracle/cases.json).

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHublEnvironment, Environment, MemoryLoader } from '../src/index.ts';

const env = new Environment();
const render = (tpl: string, ctx: Record<string, unknown> = {}) => env.fromString(tpl, 'page.html').renderWithDetails(ctx);
const out = (tpl: string, ctx: Record<string, unknown> = {}) => render(tpl, ctx).output;

describe('nested interpretation', () => {
  test('a printed string holding HubL is rendered again', () => {
    assert.equal(out(`{% set x = 3 %}{% set s = 'w="{{ x }}"' %}<img {{ s }}>`), '<img w="3">');
    assert.equal(out(`{% set x = 3 %}{% set s = 'a{% if x %}y{% endif %}b' %}[{{ s }}]`), '[ayb]');
    assert.equal(out('[{{ v }}]', { v: '{{ 1 + 1 }}' }), '[2]');
  });

  test('it happens after filters, and again for the result', () => {
    assert.equal(out(`{% set x = 3 %}{% set s = '{{ x }}' %}[{{ s|upper }}][{{ s ~ '' }}]`), '[][3]');
    assert.equal(out(`{% set x = '{{ 4 }}' %}{% set s = '{{ x }}' %}[{{ s }}]`), '[4]');
  });

  test('text that is the expression itself is printed as it is', () => {
    assert.equal(out(`{% set s = '{{ s }}' %}[{{ s }}]`), '[{{ s }}]');
  });

  test('only {{ }} does it, not {% print %} or a tag', () => {
    assert.equal(out(`{% set x = 3 %}{% set s = '{{ x }}' %}[{% print s %}]`), '[{{ x }}]');
  });

  test('the printed text runs in the current scope', () => {
    assert.equal(out(`{% set s = '{{ i }}' %}{% for i in [1, 2] %}[{{ s }}]{% endfor %}`), '[1][2]');
    assert.equal(out(`{% set s = '{% set y = 5 %}' %}[{{ s }}][{{ y }}]`), '[][5]');
  });

  test('autoescaping applies after the second render', () => {
    assert.equal(out(`{% autoescape %}{% set s = '{{ "<b>" }}' %}[{{ s }}]{% endautoescape %}`), '[&amp;lt;b&amp;gt;]');
  });

  test('text that cannot be parsed is printed as it is, with a warning', () => {
    const r = render(`{% set x = 1 %}\n[{{ '{{ 1' }}]`);
    assert.equal(r.output, '\n[{{ 1]');
    assert.equal(r.warnings.length, 1);
    assert.equal(r.warnings[0].line, 2);
  });

  test('warnings from the printed text point at the {{ }} that printed it', () => {
    const r = render(`\n\n{% set s = '{{ 1 < 2 < 3 }}' %}{{ s }}`);
    assert.ok(r.warnings.length >= 1);
    assert.ok(r.warnings.every((w) => w.line === 3), JSON.stringify(r.warnings));
  });

  test('HubL module arguments and personalization tokens are not rendered twice', () => {
    const files = {
      'm.module/module.html': '[{{ module.t }}]',
      'm.module/fields.json': '[{ "name": "t", "type": "text", "default": "d" }]',
    };
    const h = createHublEnvironment({ loader: new MemoryLoader(files) });
    const p = (tpl: string) => h.fromString(tpl, 'page.html').render({});
    assert.equal(p('{% set v = "{{ 1 + 1 }}" %}{% module "a" path="./m" t="{{ v }}" no_wrapper=True %}'), '[2]');
    assert.equal(p("[{{ personalization_token('deal.amount') }}]"), '[{{deal.amount}}]');
  });
});
