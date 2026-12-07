// SPDX-License-Identifier: GPL-3.0-or-later
//
// {% module %}: field defaults, tag arguments, wrappers and paths. The
// expected outputs follow the md_*, mp_*, mq_* and mr_* HubSpot cases.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHublEnvironment, MemoryLoader, TemplateError } from '../src/index.ts';
import { splitModuleArgs, parseLiteral } from '../src/hubl/modules.ts';

const fields = [
  { name: 't', label: 'T', type: 'text', default: 'dt' },
  { name: 'n', label: 'N', type: 'number', default: 1 },
  { name: 'b', label: 'B', type: 'boolean', default: true },
  { name: 'r', label: 'R', type: 'text', occurrence: { min: 0, max: 5 }, default: ['r1'] },
  { name: 'r2', label: 'R2', type: 'text', occurrence: { min: 0, max: 5, default: 1 }, default: ['a', 'b'] },
  { name: 'g', label: 'G', type: 'group', children: [
    { name: 'x', label: 'X', type: 'text', default: 'gx' },
    { name: 'y', label: 'Y', type: 'number', default: 5 },
  ] },
  { name: 'tint', label: 'Tint', type: 'color', default: { color: '#ff0000', opacity: 50 } },
  { name: 'cta', label: 'CTA', type: 'link', default: { url: { type: 'EXTERNAL', href: '/a' }, open_in_new_tab: true, no_follow: false } },
  { name: 'empty', label: 'Empty', type: 'text' },
  { name: 'items', label: 'Items', type: 'group', occurrence: { min: 0, max: 5 }, children: [
    { name: 'kind', label: 'Kind', type: 'text', default: 'plain' },
    { name: 'link', label: 'Link', type: 'group', children: [{ name: 'href', label: 'Href', type: 'text' }] },
  ] },
];

const files = {
  'theme/modules/card.module/module.html': '  {{ module|tojson }}\n\n',
  'theme/modules/card.module/fields.json': JSON.stringify(fields),
  'theme/modules/name.module/module.html': '{{ name }}|{{ outer }}|{{ module.empty is none }}',
  'theme/modules/name.module/fields.json': JSON.stringify(fields),
  'theme/modules/show.module/module.html': '{{ module.g.d|datetimeformat("%Y") }}|{{ module.g.f is none }}',
  'theme/modules/show.module/fields.json': JSON.stringify(fields),
  'theme/modules/broken.module/module.html': '{{ module|tojson }}',
  'theme/modules/broken.module/fields.json': JSON.stringify([{ name: 'g', type: 'group', children: { a: 1 } }, { name: '__proto__', type: 'text', default: 'x' }, null, 7]),
  'theme/modules/bad.module/module.html': '{% if %}x',
};
const env = createHublEnvironment({ loader: new MemoryLoader(files) });
const r = (tpl: string, ctx: Record<string, unknown> = {}) => env.fromString(tpl, 'theme/templates/page.html').renderWithDetails(ctx);
const out = (tpl: string, ctx: Record<string, unknown> = {}) => r(tpl, ctx).output;
// no_wrapper is quoted and comes first, so an unquoted value after it can't swallow it.
const values = (args = '') => JSON.parse(out(`{% module "m" path="../modules/card" no_wrapper="true" ${args} %}`)) as Record<string, any>;

describe('module defaults from fields.json', () => {
  test('field values, with the extra keys HubSpot adds', () => {
    const v = values();
    assert.equal(v.t, 'dt');
    assert.equal(v.type, 'module');
    assert.deepEqual(v.g, { x: 'gx', y: 5 });
    assert.deepEqual(v.r, []); // a repeater with no default count starts empty
    assert.deepEqual(v.r2, ['a', 'b']);
    assert.deepEqual(v.tint, { color: '#ff0000', css: 'rgba(255, 0, 0, 50%)', hex: '#ff0000', opacity: 50, rgb: 'rgb(255, 0, 0)', rgba: 'rgba(255, 0, 0, 0.5)' });
    assert.equal(v.cta.rel, 'noopener');
    assert.deepEqual(v.cta.url, { content_id: null, href: '/a', href_with_scheme: '/a', type: 'EXTERNAL' });
    assert.equal('empty' in v, false);
  });
  test('the output is trimmed and keys are sorted', () => {
    assert.match(out('{% module "m" path="../modules/card" no_wrapper=True %}'), /^\{"b":true,"cta":/);
  });
  test('module.html sees name, the template\'s variables, and missing fields as none', () => {
    assert.equal(out('{% set outer = "O" %}{% module "hero" path="../modules/name" no_wrapper=True %}'), 'hero|O|true');
  });
});

describe('module tag arguments', () => {
  test('values are text, converted by field type', () => {
    const v = values('n="7"');
    assert.equal(v.n, 7);
    assert.equal(values('t="7"').t, '7');
    assert.equal(values('t="none"').t, 'none');
    assert.equal(values('b=0').b, false);
    assert.equal(values('b="false"').b, false);
    assert.equal(values('t=h').t, 'h'); // not a variable
    assert.equal(values('t=\'{"a": 1}\'').t, '{"a":1}');
    assert.deepEqual(values('r=[\'p\', "q"]').r, ['p', 'q']);
  });
  test('HubL inside a value is rendered', () => {
    assert.equal(JSON.parse(out('{% set h = "V" %}{% module "m" path="../modules/card" no_wrapper="true" t="{{ h }}" %}')).t, 'V');
  });
  test('dicts are merged into groups, links and colors', () => {
    assert.deepEqual(values('g={y: 9}').g, { x: 'gx', y: 9 });
    assert.equal(values('tint={"opacity": 100}').tint.css, '#ff0000');
    assert.equal(values('cta={"no_follow": true}').cta.rel, 'nofollow noopener');
  });
  test('a dict or list holding variables is evaluated in the template\'s scope (#78)', () => {
    const set = '{% set row_id = 42 %}{% set row = {"hero": {"url": "/a b.png"}, "title": "T"} %}{% set label = "L" %}';
    const v = (args: string) => {
      const res = r(`${set}{% module "m" path="../modules/card" no_wrapper="true" ${args} %}`);
      assert.deepEqual(res.warnings.map((w) => w.message), []);
      return JSON.parse(res.output) as Record<string, any>;
    };
    // A bare variable in a nested dict, next to literal keys (seen on a published page).
    assert.deepEqual(v('g={"x": "category", "y": {"id": row_id}}').g, { x: 'category', y: { id: 42 } });
    // Filters and attribute access in a value.
    assert.deepEqual(v('g={"x": row.hero.url|escape_url}').g, { x: '/a b.png', y: 5 });
    assert.deepEqual(v('g={"x": label ~ "!", "y": row.title|length}').g, { x: 'L!', y: 1 });
    // A list of dicts mixing literals and expressions.
    assert.deepEqual(v('items=[{"kind": "custom", "link": {"href": row.hero.url}}, {"link": {"href": "/b"}}]').items, [
      { kind: 'custom', link: { href: '/a b.png' } },
      { kind: 'plain', link: { href: '/b' } },
    ]);
    assert.deepEqual(v('r=[label, "b"]').r, ['L', 'b']);
    // A bare key is the key's name, as in a HubL dict literal (not checked on a portal).
    assert.deepEqual(v('g={x: label}').g, { x: 'L', y: 5 });
    // An undefined variable is null, as Jinjava resolves it (not checked on a portal).
    assert.deepEqual(v('g={"x": missing_var}').g, { x: null, y: 5 });
    // A text field keeps the evaluated dict as JSON text.
    assert.equal(v('t={"a": label}').t, '{"a":"L"}');
    // HubL inside a quoted string is still rendered (mq_16), with or without variables beside it.
    assert.deepEqual(v('g={"x": "{{ label }}", "y": row_id}').g, { x: 'L', y: 42 });
    assert.deepEqual(v('g={"x": "{{ label }}"}').g, { x: 'L', y: 5 });
  });
  test('evaluated dict values: types kept, variables not rendered again, each argument evaluated once', () => {
    const tpl = (args: string) => `{% set code = "{{ broken" %}{% set n = 3 %}{% set seen = [] %}{% module "m" path="../modules/card" no_wrapper="true" ${args} %}`;
    // Text from a variable is used as it is, even if it looks like HubL.
    assert.deepEqual(JSON.parse(out(tpl('g={"x": code}'))).g, { x: '{{ broken', y: 5 });
    // A float is a number; a function is null; a date keeps its type.
    const v = JSON.parse(out(tpl('g={"x": n / 2, "y": n * 1.0}'))).g;
    assert.deepEqual(v, { x: 1.5, y: 3 });
    const res = r('{% macro mk() %}{% endmacro %}{% set d = "2026-01-02"|strtodate("yyyy-MM-dd") %}{% module "m" path="../modules/show" no_wrapper="true" g={"d": d, "f": mk} %}');
    assert.equal(res.output, '2026|true');
    assert.deepEqual(res.warnings.map((w) => w.message), []);
    // The argument runs once, though the tag reads it more than once.
    assert.match(out(`${tpl('g={"x": seen.append(1)}')}{{ seen|length }}`), /1$/);
  });
  test('a dict whose expression fails warns and stays text', () => {
    const res = r('{% module "m" path="../modules/card" no_wrapper="true" t={"a": 1 is nosuchtest} %}');
    assert.equal(JSON.parse(res.output).t, '{a: 1 is nosuchtest}');
    assert.match(res.warnings[0].message, /Unknown test "nosuchtest", in the module argument \{"a": 1 is nosuchtest\}; it is used as text/);
  });
  test('a dict that is not a valid expression stays text', () => {
    assert.equal(values('t={"a": b').t, '{a: b');
    assert.equal(values('t=heading').t, 'heading');
  });
  test('an unquoted value runs on into the next argument, with a warning', () => {
    const res = r('{% module "m" path="../modules/card" n=7 t="x" no_wrapper=True %}');
    const v = JSON.parse(res.output);
    assert.equal(v.n, 1);
    assert.equal(v.t, 'dt');
    assert.match(res.warnings[0].message, /"n=7 t" isn't one argument/);
  });
  test('HubL in an unquoted value keeps its quotes (mq_braces_quotes)', () => {
    const v = values(`t={{ "a" ~ 'b' }} n={{ 'x' == 'x' }}`);
    assert.equal(v.t, 'ab');
    assert.equal(v.n, 'true');
  });
  test('a comma ends an unquoted value; a line break alone does not (mq_comma_*, mq_nl)', () => {
    for (const sep of [', ', ',', ',\n  ']) {
      const res = r(`{% module "m" path="../modules/card" no_wrapper="true" n=7${sep}g={"y": 9} %}`);
      assert.equal(JSON.parse(res.output).n, 7);
      assert.deepEqual(JSON.parse(res.output).g, { x: 'gx', y: 9 });
      assert.equal(res.warnings.length, 0);
    }
    assert.deepEqual(splitModuleArgs('b=false, t="x"').params, [['b', 'false'], ['t', '"x"']]);
    assert.deepEqual(splitModuleArgs('n=7\n t="x"').params, [['n=7\n t', '"x"']]);
    assert.deepEqual(splitModuleArgs('g={"a": 1, "b": 2}, t="x"').params, [['g', '{"a": 1, "b": 2}'], ['t', '"x"']]);
    // A comma cuts an unquoted value short; the rest is ignored, with a warning (mq_comma_text_end).
    const cut = r('{% module "m" path="../modules/card" no_wrapper="true" t=Hello, World %}');
    assert.equal(JSON.parse(cut.output).t, 'Hello');
    assert.match(cut.warnings[0].message, /"World" isn't an argument .* a comma ends an unquoted one/);
    assert.doesNotMatch(r('{% module "m" path="../modules/card" no_wrapper="true" t="x" "extra" %}').warnings[0].message, /comma|""/);
  });
  test('splitModuleArgs and parseLiteral', () => {
    assert.deepEqual(splitModuleArgs(' "a" path="p" t="x"n=7 heading=heading ~ "!"'), { name: 'a', params: [['path', '"p"'], ['t', '"x"'], ['n=7 heading', 'heading ~ "!"']] });
    assert.deepEqual(parseLiteral("{a: [1, 'b', True, none]}"), { a: [1, 'b', true, null] });
    assert.equal(parseLiteral('h'), undefined);
  });
});

describe('broken modules', () => {
  test('a malformed fields.json is skipped over, not fatal', () => {
    assert.equal(out('{% module "m" path="../modules/broken" no_wrapper="true" %}'), '{"g":{},"type":"module"}');
  });
  test('a syntax error in module.html is not reported as a missing module', () => {
    const res = (() => { try { return r('{% module "m" path="../modules/bad" %}'); } catch (e) { return e as Error; } })();
    const text = res instanceof Error ? res.message : res.output + res.warnings.map((w) => w.message).join();
    assert.doesNotMatch(text, /no module at|not found/);
  });
  test('the tag name needs no space after it', () => {
    assert.equal(out('{%module"hero" path="../modules/name" no_wrapper=True%}'), 'hero||true');
  });
});

describe('module wrappers and paths', () => {
  const WRAP = 'class="hs_cos_wrapper hs_cos_wrapper_widget hs_cos_wrapper_type_module" style="" data-hs-cos-general-type="widget" data-hs-cos-type="module"';
  test('a module is wrapped in a div', () => {
    assert.equal(out('{% module "hero" path="../modules/name" %}'), `<div id="hs_cos_wrapper_hero" ${WRAP}>hero||true</div>`);
  });
  test('absolute, relative and .module paths', () => {
    for (const p of ['/theme/modules/name', '../modules/name.module', '/theme/modules/name.module/']) {
      assert.equal(out(`{% module "a" path="${p}" no_wrapper=True %}`), 'a||true', p);
    }
  });
  test('a missing module leaves a comment in a span, and warns', () => {
    const res = r('{% module "x" path="theme/modules/name" %}'); // bare paths are relative to the template
    assert.equal(res.output, `<span id="hs_cos_wrapper_x" ${WRAP}><!-- custom widget definition not found (portalId: null, path: null, moduleId: null) --></span>`);
    assert.match(res.warnings[0].message, /no module at "theme\/modules\/name"/);
  });
  test('a module with no name', () => {
    const res = r('{% module path="../modules/name" %}');
    assert.equal(res.output, `<span id="hs_cos_wrapper_" ${WRAP}><!-- error rendering module tag: no name provided --></span>`);
    assert.equal(res.warnings.length, 1);
  });
  test('export_to_template_context fills widget_data instead of rendering', () => {
    assert.equal(out('{% module "e" path="../modules/card" t="E" export_to_template_context=True %}[{{ widget_data.e.t }}]'), '[E]');
  });
});

describe('module_block', () => {
  const e = createHublEnvironment({ loader: new MemoryLoader({
    'theme/modules/m.module/module.html': '{{ name }}:{{ module.t }}:{{ module.n + 1 }}:{{ module.l|join(",") }}',
    'theme/modules/m.module/fields.json': '[{ "name": "t", "type": "text", "default": "dt" }, { "name": "n", "type": "number", "default": 1 }, { "name": "l", "type": "text", "occurrence": { "default": 1 }, "default": ["a"] }]',
    'theme/modules/grp.module/module.html': '{{ module.g|tojson }}',
    'theme/modules/grp.module/fields.json': '[{ "name": "g", "type": "group", "children": [{ "name": "x", "type": "text", "default": "gx" }, { "name": "y", "type": "number", "default": 2 }], "default": { "x": "gx", "y": 2 } }]',
  }) });
  const r = (tpl: string) => e.fromString(tpl, 'theme/templates/page.html').renderWithDetails({});
  const W = (id: string, body: string) => `<div id="hs_cos_wrapper_${id}" class="hs_cos_wrapper hs_cos_wrapper_widget hs_cos_wrapper_type_module" style="" data-hs-cos-general-type="widget" data-hs-cos-type="module">${body}</div>`;
  test('module_attribute sets fields, typed like tag arguments (mb_attr, mb_card_types)', () => {
    const res = r('{% module_block module "b" path="../modules/m" %}{% module_attribute "t" %}Hi {{ 1 + 1 }}{% end_module_attribute %}{% module_attribute "n" %}7{% end_module_attribute %}{% module_attribute "l" is_json=true %}["x", "y"]{% end_module_attribute %}{% end_module_block %}');
    assert.equal(res.output, W('b', 'b:Hi 2:8:x,y'));
    assert.equal(res.warnings.length, 0);
  });
  test('an is_json body is read as JSON before its HubL runs (mb_json_*)', () => {
    const g = (body: string, json = ' is_json=true') => {
      const res = r(`{% set n = 5 %}{% set k = "KK" %}{% module_block module "b" path="../modules/grp" no_wrapper="true" %}{% module_attribute "g"${json} %}${body}{% end_module_attribute %}{% end_module_block %}`);
      return { g: JSON.parse(res.output), warnings: res.warnings.map((w) => w.message) };
    };
    // HubL inside a string is filled in.
    assert.deepEqual(g('{"x": "{{ k }}"}'), { g: { x: 'KK', y: 2 }, warnings: [] });
    // HubL outside a string makes the JSON invalid: the field gets the rendered text.
    const bad = g('{"x": "K", "y": {{ n }}}');
    assert.equal(bad.g, '{"x": "K", "y": 5}');
    assert.match(bad.warnings[0], /reads the body as JSON before it runs the HubL/);
    // Without is_json the body runs first, then is read (mb_nojson_hubl_number).
    assert.deepEqual(g('{"x": "K", "y": {{ n }}}', ''), { g: { x: 'K', y: 5 }, warnings: [] });
    // is_json="false" is false; an empty body is null; a JSON string loses its quotes (mb_json_false_str, _empty, _scalar_text).
    assert.deepEqual(g('{"x": "K", "y": {{ n }}}', ' is_json="false"'), { g: { x: 'K', y: 5 }, warnings: [] });
    assert.deepEqual(g(''), { g: null, warnings: [] });
    assert.deepEqual(g('{"x": {{ k|tojson }}}').g, '{"x": "KK"}');
    const trailing = g('{"x": "{{ k }}",}');
    assert.equal(trailing.g, '{"x": "KK",}');
    assert.match(trailing.warnings[0], /isn't valid JSON/);
    const t = r('{% module_block module "b" path="../modules/m" %}{% module_attribute "t" is_json=true %}"abc"{% end_module_attribute %}{% end_module_block %}');
    assert.equal(t.output, W('b', 'b:abc:2:a'));
    // Outside a block: one warning, not a JSON one too.
    assert.equal(r('{% module_attribute "g" is_json=true %}{"y": {{ n }}}{% end_module_attribute %}').warnings.length, 1);
    // Its body still runs.
    assert.equal(r('{% module_attribute "t" %}{% set q = 1 %}{% end_module_attribute %}[{{ q }}]').output, '[1]');
    // HubL side by side outside a string is still blamed.
    assert.match(g('{"y": {{ n }}{{ n }}}').warnings[0], /reads the body as JSON before/);
  });
  test('the body runs as template code; the last attribute wins (mb_body_code, mb_attr_twice)', () => {
    assert.equal(r('{% module_block module "b" path="../modules/m" %}TEXT{% set leak = "L" %}{% if true %}{% module_attribute "t" %}one{% end_module_attribute %}{% endif %}{% module_attribute "t" %}two{% end_module_attribute %}{% end_module_block %}[{{ leak }}]').output,
      W('b', 'b:two:2:a') + '[L]');
  });
  test('a tag argument beats a module_attribute, with a warning; commas are allowed (mb_head_and_attr, mb_comma)', () => {
    const res = r('{% module_block module "b", path="../modules/m", t="head" %}{% module_attribute "t" %}attr{% end_module_attribute %}{% end_module_block %}');
    assert.equal(res.output, W('b', 'b:head:2:a'));
    assert.match(res.warnings[0].message, /ignores \{% module_attribute "t" %\}/);
  });
  test('without the word module it renders nothing (mb_no_module_kw)', () => {
    const res = r('[{% module_block "b" path="../modules/m" %}{% end_module_block %}]');
    assert.equal(res.output, '[]');
    assert.match(res.warnings[0].message, /starts with the word "module"/);
  });
  test('module_attribute outside a block renders nothing (mb_attr_outside)', () => {
    const res = r('[{% module_attribute "t" %}X{% end_module_attribute %}]');
    assert.equal(res.output, '[]');
    assert.equal(res.warnings.length, 1);
  });
});

describe('module_block edge cases', () => {
  const e = createHublEnvironment({ loader: new MemoryLoader({
    'theme/modules/m.module/module.html': '{{ name }}:{{ module.t }}',
    'theme/modules/m.module/fields.json': '[{ "name": "t", "type": "text", "default": "dt" }]',
    'theme/modules/x.module/module.html': '{% module_attribute "t" %}LEAK{% end_module_attribute %}x',
    'theme/templates/attr.html': '{% module_attribute "t" %}INC{% end_module_attribute %}',
  }) });
  const r = (tpl: string) => e.fromString(tpl, 'theme/templates/page.html').renderWithDetails({});
  const body = (html: string) => html.replace(/<[^>]+>/g, '');
  test('the keyword is lowercase "module" and a space (mb_kw_modules, mb_kw_upper, mb_kw_nospace)', () => {
    for (const kw of ['modules "b"', 'MODULE "b"', 'module"b"']) assert.equal(r(`[{% module_block ${kw} path="../modules/m" %}{% end_module_block %}]`).output, '[]', kw);
  });
  test('a module_attribute from an include or a macro counts (mb_attr_include, mb_attr_macro)', () => {
    assert.equal(body(r('{% module_block module "b" path="../modules/m" %}{% include "./attr.html" %}{% end_module_block %}').output), 'b:INC');
    assert.equal(body(r('{% macro a() %}{% module_attribute "t" %}MAC{% end_module_attribute %}{% endmacro %}{% module_block module "b" path="../modules/m" %}{{ a() }}{% end_module_block %}').output), 'b:MAC');
  });
  test('module_attribute can set the path (mb_attr_path); unknown names warn', () => {
    const res = r('{% module_block module "b" %}{% module_attribute "path" %}../modules/m{% end_module_attribute %}{% module_attribute "nope" %}x{% end_module_attribute %}{% end_module_block %}');
    assert.equal(body(res.output), 'b:dt');
    assert.match(res.warnings[0].message, /no field named "nope"/);
  });
  test('module.html can\'t set the fields of the block it is rendered in', () => {
    const res = r('{% module_block module "b" path="../modules/m" %}{% module "i" path="../modules/x" %}{% end_module_block %}');
    assert.equal(body(res.output), 'b:dt');
    assert.match(res.warnings[0].message, /only works inside a module_block/);
    assert.equal(res.extras.size, 0);
  });
  test('nested blocks keep their own attributes', () => {
    assert.equal(body(r('{% module_block module "o" path="../modules/m" %}{% module_attribute "t" %}[{% module_block module "i" path="../modules/m" %}{% module_attribute "t" %}in{% end_module_attribute %}{% end_module_block %}]{% end_module_attribute %}{% end_module_block %}').output), 'o:[i:in]');
  });
  test('warnings point at the tag, not the end of its body', () => {
    const res = r('a\n{% module_block module path="../modules/m" %}\n\n\n{{ 1 }}\n{% end_module_block %}');
    assert.match(res.warnings[0].message, /^module_block: the tag needs a name first, as in \{% module_block module/);
    assert.equal(res.warnings[0].line, 2);
  });
});

describe('macros imported into module.html', () => {
  // A helper macro reads module from the scope it's called in, as on a HubSpot page.
  const menv = createHublEnvironment({ loader: new MemoryLoader({
    'theme/helpers/macros.html': '{% macro intro() %}<h2>{{ module.heading }}</h2>{% endmacro %}',
    'theme/modules/promo.module/module.html': '{% from "../../helpers/macros.html" import intro %}{{ intro() }}',
    'theme/modules/promo.module/fields.json': JSON.stringify([{ name: 'heading', label: 'Heading', type: 'text', default: 'Default' }]),
    'theme/templates/page.html': '{% module "p1" path="../modules/promo" heading="Hello" %}|{% module "p2" path="../modules/promo" %}',
  }) });
  test('the macro sees the module\'s fields', () => {
    const out = menv.getTemplate('theme/templates/page.html').render();
    assert.match(out, /<h2>Hello<\/h2>.*\|.*<h2>Default<\/h2>/s);
  });
});

describe('field names HubSpot refuses on upload (#98)', () => {
  const files = {
    'theme/modules/team.module/module.html': '{% for item in module.people %}{{ item.name }};{% endfor %}',
    'theme/modules/team.module/fields.json': JSON.stringify([
      { name: 'people', label: 'People', type: 'group', occurrence: { min: 0, max: 5, default: 2 }, children: [
        { name: 'name', label: 'Name', type: 'text', default: 'Ann' },
      ], default: [{ name: 'Ann' }, { name: 'Bo' }] },
    ]),
    'theme/modules/top.module/module.html': '{{ module.name }}',
    'theme/modules/top.module/fields.json': JSON.stringify([{ name: 'name', label: 'Name', type: 'text', default: 'Top' }]),
    'theme/modules/ok.module/module.html': '{{ module.title }}',
    'theme/modules/ok.module/fields.json': JSON.stringify([{ name: 'title', label: 'name', type: 'text', default: 'name' }]),
  };
  const render = (tpl: string, strict = false) => createHublEnvironment({ loader: new MemoryLoader(files), strict }).fromString(tpl, 'theme/templates/page.html').renderWithDetails({});
  test('a field named "name" inside a repeater still renders, with a warning naming the module and the field', () => {
    const res = render('{% module "t" path="../modules/team" no_wrapper=true %}');
    assert.equal(res.output, 'Ann;Bo;');
    assert.equal(res.warnings.length, 1);
    assert.match(res.warnings[0].message, /^theme\/modules\/team\.module\/fields\.json: HubSpot won't upload a field named "name" \(people\.name\)/);
    assert.match(res.warnings[0].message, /field name cannot be 'name'/);
  });
  test('at the top level too', () => {
    const res = render('{% module "t" path="../modules/top" no_wrapper=true %}');
    assert.equal(res.output, 'Top');
    assert.deepEqual(res.warnings.map((w) => /\((.*?)\)/.exec(w.message)?.[1]), ['name']);
  });
  test('once per module and render, however often it is used', () => {
    const res = render('{% module "a" path="../modules/top" %}{% module "b" path="../modules/top" %}{% module "c" path="../modules/team" %}');
    assert.equal(res.warnings.length, 2);
    assert.equal(res.extras.size, 0);
  });
  test('a label or default of "name" is fine', () => {
    const res = render('{% module "o" path="../modules/ok" no_wrapper=true %}');
    assert.equal(res.output, 'name');
    assert.deepEqual(res.warnings, []);
    assert.equal(res.extras.size, 0);
  });
  test('"body" warns too, with the error a portal gave for it', () => {
    const e = createHublEnvironment({ loader: new MemoryLoader({
      'theme/modules/b.module/module.html': '{{ module.body }}',
      'theme/modules/b.module/fields.json': JSON.stringify([{ name: 'body', label: 'Body', type: 'text', default: 'B' }]),
    }) });
    const res = e.fromString('{% module "b" path="../modules/b" no_wrapper=true %}', 'theme/templates/page.html').renderWithDetails({});
    assert.equal(res.output, 'B');
    assert.equal(res.warnings.length, 1);
    assert.match(res.warnings[0].message, /field named "body" \(body\): the upload fails with "field name cannot be 'body'", and/);
  });
  test('is an error under --strict', () => {
    assert.throws(() => render('{% module "t" path="../modules/team" %}', true), (e: unknown) => e instanceof TemplateError && /field named "name" \(people\.name\)/.test(e.message));
  });
});
