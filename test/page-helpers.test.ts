// SPDX-License-Identifier: GPL-3.0-or-later
//
// Small page helpers (src/hubl/page-helpers.ts) and sanitize_html (sanitize.ts), following the helper_* and sanitize_html_* cases
// in oracle/hubspot-cases.json.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHublEnvironment, MemoryLoader } from '../src/index.ts';

const render = (t: string, site: Record<string, unknown> = {}) =>
  createHublEnvironment({ loader: new MemoryLoader({ p: t }), site }).getTemplate('p').renderWithDetails({});

test('personalization_token: default, capitals, deal/ticket tokens, and ""', () => {
  const r = render("[{{ personalization_token('contact.firstname', 'Friend') }}|{{ personalization_token('contact.email') }}|{{ personalization_token('owner.firstname', 'O') }}|{{ personalization_token('deal.amount', 5) }}|{{ personalization_token('contact', 'D') }}|{{ personalization_token('a.b.c', 'D') }}|{{ personalization_token('contact.firstname', default='K') }}]");
  assert.equal(r.output, '[Friend|CONTACT.EMAIL|O|{{deal.amount}}|||K]');
  assert.equal(r.warnings.length, 2);
});

test('personalization_token reads request.contact when the site sets one', () => {
  assert.equal(render("{{ personalization_token('contact.firstname', 'Friend') }}|{{ personalization_token('contact.lastname', 'X') }}", { request: { contact: { firstname: 'Ada' } } }).output, 'Ada|X');
});

test('personalization_token: the object type is case-sensitive; unknown types give ""', () => {
  const r = render("[{{ personalization_token('DEAL.amount') }}|{{ personalization_token('Deal.amount', 'x') }}|{{ personalization_token('Contact.firstname') }}|{{ personalization_token('contact.FirstName') }}|{{ personalization_token('foo.bar', 'D') }}|{{ type(personalization_token('contact.x', 5)) }}]");
  assert.equal(r.output, '[|x||CONTACT.FIRSTNAME||str]');
  assert.equal(r.warnings.length, 4);
});

test('personalization_token reads the contact variable before request.contact', () => {
  const t = "{{ personalization_token('contact.firstname') }}|{{ personalization_token('contact.lastname') }}|{{ personalization_token('contact.toString', 'T') }}";
  const env = createHublEnvironment({ loader: new MemoryLoader({ p: t }), site: { request: { contact: { firstname: 'Ada', lastname: 'L' } } } });
  assert.equal(env.getTemplate('p').renderWithDetails({ contact: { firstname: 'Grace' } }).output, 'Grace|L|T');
});

test('require_personalization_properties renders nothing', () => {
  const r = render("[{{ require_personalization_properties(['firstname']) }}|{% set x = require_personalization_properties(['firstname']) %}{{ x is defined }}]");
  assert.equal(r.output, '[|false]');
});

test('flag_content_for_access_check, include_default_custom_css and module_asset_url', () => {
  const r = render("[{{ flag_content_for_access_check(123) }}|{{ flag_content_for_access_check('abc') }}|{{ include_default_custom_css() }}|{{ module_asset_url('a b') }}|{{ module_asset_url(none) }}]");
  assert.equal(r.output, "[hs-member-content-access=\"123\"|||(missing asset 'a b')|]");
  assert.equal(r.warnings.length, 3);
});

test('sanitize_html: allowlisted tags and attributes, safe URLs, CSS and structure', () => {
  const r = (t: string) => render(t).output;
  assert.equal(r(`{{ '<p onclick="x()" class="c">t<span>plain</span><script>bad()</script>z</p><a href="javascript:x">J</a><a href="https://e.com" target="_blank" rel="nofollow" title="T">L</a><img src="data:x">'|sanitize_html }}`),
    '<p class="c">tplainz</p>J<a href="https://e.com" target="_blank" rel="nofollow noopener noreferrer">L</a>');
  assert.equal(r(`{{ '<table><tr><td>1</td></tr></table><div style="COLOR:Blue; position:fixed; font-family: Arial, sans-serif; background: url(x)">d</div>'|sanitize_html }}`),
    `<table><tbody><tr><td>1</td></tr></tbody></table><div style="color:blue;font-family:'arial' , sans-serif">d</div>`);
  assert.equal(r(`[{{ '& 1 < 2 &nbsp;<b>x'|sanitize_html }}|{{ none|sanitize_html }}|{{ '<span class="a">x<span>y</span>z</span><p id>i</p>'|sanitize_html }}]`),
    '[&amp; 1 &lt; 2 &nbsp;<b>x</b>||<span class="a">xyz</span><p id="id">i</p>]');
});

test('sanitize_html runs in linear time on hostile input', () => {
  const t0 = Date.now();
  const env = createHublEnvironment({ loader: new MemoryLoader({ p: '{{ x|sanitize_html|length }}' }) });
  for (const x of ['<script>a</script>'.repeat(20000), '<li>'.repeat(20000), '<table><td>'.repeat(5000), '<a href="x">'.repeat(20000), '<!'.repeat(20000), '<b>'.repeat(20000) + '</i>'.repeat(20000), '<b>'.repeat(20000) + '<div>'.repeat(20000), '<p><td><p>' + '<div>'.repeat(40000), '<a href="x"><td>' + '<a href="y">'.repeat(20000), '<div>'.repeat(40000) + '<table>' + '<tbody>'.repeat(40000), '<div>'.repeat(40000) + '<table>' + '<caption>'.repeat(40000)]) {
    env.getTemplate('p').renderWithDetails({ x });
  }
  assert.ok(Date.now() - t0 < 3000, `took ${Date.now() - t0}ms`);
});

test('sanitize_html: hidden javascript: URLs, CSS string escapes, stray "=" and cut-off tags', () => {
  const r = (t: string) => render(t).output;
  assert.equal(r(`{{ '<a href="java\tscript:x">a</a><a href="java&#13;script:x">b</a><a href="&#x1f;javascript:x">c</a><img src="java&#10;script:x"><a href="/p?q=a:b">d</a>'|sanitize_html }}`),
    'abc<a href="/p?q=a:b">d</a>');
  assert.equal(r(`{{ '<div style="font-family:\\'a\\\\\\'">x</div>'|sanitize_html }}`), `<div style="font-family:'a'">x</div>`);
  assert.equal(r(`{{ '<a =x href="https://e.com">e</a>|<a href="https://e.com"'|sanitize_html }}`), '<a href="https://e.com">e</a>|');
});

// HubSpot's rich text editor writes this call into content; a published page
// printed nothing where it stood (and added @font-face rules to its head).
test('include_custom_fonts prints nothing and warns once per render', () => {
  const call = '{{ include_custom_fonts({"Example Sans":["Bold","Light Italic"]}) }}';
  const r = render(`<h2>A</h2>${call}<p>B</p>${call}|{{ include_custom_fonts() }}`);
  assert.equal(r.output, '<h2>A</h2><p>B</p>|');
  assert.equal(r.warnings.length, 2);
  assert.match(r.warnings[0].message, /include_custom_fonts\("Example Sans"\): HubSpot adds @font-face rules/);
  assert.match(r.warnings[1].message, /include_custom_fonts\(\): it takes a dict of font names/);
  assert.equal(r.extras.size, 0);
  assert.match(render('{{ include_custom_fonts("Example Sans") }}').warnings[0].message, /include_custom_fonts\("Example Sans"\): it takes a dict/);
  // As it arrives on a page: inside rich text, printed by {{ }} and rendered again.
  const rt = render(`{% set html = '<h2>Why?</h2>${call}' %}{{ html }}`);
  assert.equal(rt.output, '<h2>Why?</h2>');
  assert.equal(rt.warnings.length, 1);
});
