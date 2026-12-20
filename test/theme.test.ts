// SPDX-License-Identifier: GPL-3.0-or-later
//
// The theme variable (src/hubl/theme.ts), following the theme_* cases in
// oracle/hubspot-cases.json.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHublEnvironment, Environment, MemoryLoader } from '../src/index.ts';

const fields = [
  { name: 'colors', type: 'group', children: [
    { name: 'primary', type: 'color', default: { color: '#336699', opacity: 50 } },
    { name: 'none', type: 'color' },
  ] },
  { name: 'base', type: 'font', default: { font: 'Lato', font_set: 'GOOGLE', size: 16, size_unit: 'px', color: '#222222', styles: { 'font-weight': '400' } } },
  { name: 'max_width', type: 'number', default: 1200 },
  { name: 'count', type: 'number' },
  { name: 'gap', type: 'spacing', default: { margin: { top: { value: 1, units: 'rem' } }, padding: { left: { value: 5, units: 'px' }, right: { value: 6, units: '%' } } } },
];

function render(page: string, files: Record<string, string>, opts: { themeSettings?: Record<string, unknown> } = {}) {
  const env = createHublEnvironment({ loader: new MemoryLoader(files), ...opts });
  return env.getTemplate(page).renderWithDetails({});
}

const theme = (extra: Record<string, string> = {}) => ({
  'my-theme/theme.json': '{"label": "My theme"}',
  'my-theme/fields.json': JSON.stringify(fields),
  ...extra,
});

describe('theme', () => {
  test('field defaults, from the nearest folder with theme.json', () => {
    const r = render('my-theme/templates/page.html', theme({
      'my-theme/templates/page.html': '{{ theme.max_width }}|{{ theme.colors.primary.css }}|{{ theme.colors.none.css }}|{{ theme.count }}|{{ type(theme.count) }}|{{ theme|length }}',
    }));
    assert.equal(r.output, '1200|rgba(51, 102, 153, 50%)|||null|5');
    assert.deepEqual(r.warnings, []);
  });
  test('theme and its groups print their keys with empty values, in HashMap order', () => {
    const r = render('my-theme/templates/page.html', theme({ 'my-theme/templates/page.html': '{{ theme }}|{{ theme.colors }}' }));
    assert.equal(r.output, '{max_width=, gap=, count=, colors=, base=}|{none=, primary=}');
  });
  test('color, font and spacing values', () => {
    const r = render('my-theme/templates/page.html', theme({
      'my-theme/templates/page.html': '{{ theme.colors.primary }}\n{{ theme.colors.none }}\n{{ theme.base.css }}\n{{ theme.base.style }}\n{{ theme.gap.css }}',
    }));
    assert.equal(r.output, [
      '{color=#336699, opacity=50, rgba=rgba(51, 102, 153, 0.5), rgb=rgb(51, 102, 153), hex=#336699, css=rgba(51, 102, 153, 50%)}',
      '{color=null, opacity=null, rgba=null, rgb=null, hex=null, css=}',
      'color: #222222;font-size: 16px;font-weight: 400; font-family: Lato;',
      'font-weight: 400; text-decoration: none; font-family: Lato; font-style: normal',
      'padding-right: 6%;\npadding-left: 5px;\nmargin-top: 1rem;\n',
    ].join('\n'));
  });
  test('includes see the page\'s theme', () => {
    const r = render('my-theme/templates/page.html', theme({
      'my-theme/templates/page.html': "{% include '../partials/p.html' %}",
      'my-theme/partials/p.html': 'P:{{ theme.max_width }}',
    }));
    assert.equal(r.output, 'P:1200');
  });
  test('themeSettings are laid over the defaults', () => {
    const r = render('my-theme/templates/page.html', theme({
      'my-theme/templates/page.html': '{{ theme.max_width }}|{{ theme.colors.primary.css }}|{{ theme.count }}',
    }), { themeSettings: { max_width: 960, colors: { primary: { opacity: 100 } }, count: 3 } });
    assert.equal(r.output, '960|#336699|3');
  });
  test('outside a theme, theme is {}', () => {
    const r = render('page.html', { 'page.html': '{{ theme }}|{{ type(theme) }}|{{ theme.x }}|{{ theme|length }}' });
    assert.equal(r.output, '{}|dict||0');
  });
  test('a broken fields.json gives {} with a warning', () => {
    const r = render('t/page.html', { 't/theme.json': '{}', 't/fields.json': '[oops', 't/page.html': '{{ theme }}' });
    assert.equal(r.output, '{}');
    assert.match(r.warnings[0].message, /fields\.json isn't valid JSON/);
  });
  test('a variable named theme wins', () => {
    const env = createHublEnvironment({ loader: new MemoryLoader(theme({ 'my-theme/t.html': '{{ theme }}' })) });
    assert.equal(env.getTemplate('my-theme/t.html').render({ theme: 'mine' }), 'mine');
  });
});

describe('Environment.addLazyGlobal', () => {
  test('computed once per render, from the page', () => {
    let calls = 0;
    const env = new Environment({ loader: new MemoryLoader({ 'a.html': "{{ g }}{% include 'b.html' %}", 'b.html': '{{ g }}' }) });
    env.addLazyGlobal('g', (ctx) => { calls++; return `[${ctx.page}]`; });
    assert.equal(env.getTemplate('a.html').render(), '[a.html][a.html]');
    assert.equal(calls, 1);
    env.getTemplate('a.html').render();
    assert.equal(calls, 2);
  });
});

describe('theme settings: review follow-ups', () => {
  const page = { 'my-theme/templates/page.html': '' };
  test('templates can\'t change the settings object, and renders don\'t share values', () => {
    const settings = { logo: { src: 'a.png' } };
    const env = createHublEnvironment({
      loader: new MemoryLoader({ 'th/theme.json': '{}', 'th/fields.json': '[{"name":"logo","type":"image"}]', 'th/p.html': "{{ theme.logo.src }}{% do theme.logo.update({'src':'HACK'}) %}" }),
      themeSettings: settings,
    });
    assert.equal(env.getTemplate('th/p.html').render(), 'a.png');
    assert.equal(env.getTemplate('th/p.html').render(), 'a.png');
    assert.deepEqual(settings, { logo: { src: 'a.png' } });
  });
  test('unknown settings and wrongly shaped values are warned about', () => {
    const r = render('my-theme/templates/page.html', theme({ ...page, 'my-theme/templates/page.html': '{{ theme.colors.primary.css }}' }),
      { themeSettings: { nope: 1, colors: { primary: '#fff', bogus: 1 } } });
    assert.equal(r.output, 'rgba(51, 102, 153, 50%)');
    const msgs = r.warnings.map((w) => w.message).join('\n');
    assert.match(msgs, /theme setting nope: fields\.json has no such field/);
    assert.match(msgs, /theme setting colors\.bogus/);
    assert.match(msgs, /theme setting colors\.primary: a color field's value is an object/);
  });
  test('settings with no theme to apply to are warned about', () => {
    const r = render('page.html', { 'page.html': '{{ theme }}' }, { themeSettings: { a: 1 } });
    assert.equal(r.output, '{}');
    assert.match(r.warnings[0].message, /no theme\.json/);
  });
  test('a child theme without fields.json uses its parent\'s', () => {
    const r = render('child/templates/p.html', {
      'parent/theme.json': '{}',
      'parent/fields.json': '[{"name":"w","type":"number","default":5}]',
      'child/theme.json': '{"extends": "parent"}',
      'child/templates/p.html': '{{ theme.w }}',
    });
    assert.equal(r.output, '5');
    const hs = render('child/p.html', { 'child/theme.json': '{"extends": "@hubspot/growth"}', 'child/p.html': '{{ theme }}' });
    assert.equal(hs.output, '{}');
    assert.match(hs.warnings[0].message, /@hubspot\/growth/);
  });
});

describe('font fields: style, variants and inherited values (#94)', () => {
  const fontTheme = (fontFields: unknown[], page: string) => ({
    't/theme.json': '{}',
    't/fields.json': JSON.stringify([{ name: 'type', type: 'group', children: fontFields }]),
    't/p.html': page,
  });
  const body = { name: 'base', type: 'font', default: { font: 'Example Sans', font_set: 'GOOGLE', size: { units: 'px', value: 16 }, variant: 'regular' } };
  const heading = {
    name: 'heading', type: 'font', default: { color: '#333', size: { units: 'px', value: 42 }, variant: '300' },
    inherited_value: { property_value_paths: { font: 'theme.type.base.font', font_set: 'theme.type.base.font_set' } },
  };

  test('a font inherited through property_value_paths gives the style a published page shows', () => {
    const r = render('t/p.html', fontTheme([body, heading], 'h2 { {{ theme.type.heading.style }}; font-size: 42px; }|{{ theme.type.heading.font_set }}'));
    assert.equal(r.output, "h2 { font-family: 'Example Sans'; font-style: normal; font-weight: 300; text-decoration: none; font-size: 42px; }|GOOGLE");
    assert.deepEqual(r.warnings, []);
  });
  test('variants: regular and italic are the normal weight; 700italic is both', () => {
    const f = (name: string, variant: string) => ({ name, type: 'font', default: { font: 'Example Serif', variant } });
    const r = render('t/p.html', fontTheme([body, f('i', 'italic'), f('bi', '700italic'), f('w', '500')],
      '{{ theme.type.base.style }}\n{{ theme.type.i.style }}\n{{ theme.type.bi.style }}\n{{ theme.type.w.style }}'));
    assert.equal(r.output, [
      "font-family: 'Example Sans'; font-style: normal; font-weight: normal; text-decoration: none",
      "font-family: 'Example Serif'; font-style: italic; font-weight: normal; text-decoration: none",
      "font-family: 'Example Serif'; font-style: italic; font-weight: 700; text-decoration: none",
      "font-family: 'Example Serif'; font-style: normal; font-weight: 500; text-decoration: none",
    ].join('\n'));
  });
  test('a one-word name prints bare; a name with a space is quoted, before the fallback', () => {
    const r = render('t/p.html', fontTheme([
      { name: 'a', type: 'font', default: { font: 'Lato', variant: '700', fallback: 'serif' } },
      { name: 'b', type: 'font', default: { font: 'Example Sans', fallback: 'sans-serif' } },
    ], '{{ theme.type.a.style }}\n{{ theme.type.b.styles["font-family"] }}'));
    assert.equal(r.output, "font-family: Lato, serif; font-style: normal; font-weight: 700; text-decoration: none\n'Example Sans', sans-serif");
  });
  test('a font with no family, and nothing to inherit one from, has no style', () => {
    const r = render('t/p.html', fontTheme([{ name: 'x', type: 'font', default: { variant: '300' } }], '[{{ theme.type.x.style }}][{{ theme.type.x.css }}][{{ theme.type.x.variant }}]'));
    assert.equal(r.output, '[][][300]');
    assert.deepEqual(r.warnings, []);
  });
  test('a size given as {value, units} goes into css', () => {
    const r = render('t/p.html', fontTheme([body], '{{ theme.type.base.css }}'));
    assert.equal(r.output, "font-size: 16px;font-family: 'Example Sans';");
  });
  test('inherited values follow theme settings, and a setting on the field itself wins', () => {
    const files = fontTheme([body, heading], '{{ theme.type.heading.font }}');
    assert.equal(render('t/p.html', files, { themeSettings: { type: { base: { font: 'Other Sans' } } } }).output, 'Other Sans');
    assert.equal(render('t/p.html', files, { themeSettings: { type: { heading: { font: 'Mine' } } } }).output, 'Mine');
  });
  test('default_value_path inherits the whole value; chains are followed', () => {
    const r = render('t/p.html', fontTheme([
      body,
      { name: 'mid', type: 'font', default: { variant: '500' }, inherited_value: { default_value_path: 'theme.type.base' } },
      { name: 'end', type: 'font', inherited_value: { property_value_paths: { font: 'theme.type.mid.font', variant: 'theme.type.mid.variant' } } },
    ], '{{ theme.type.mid.style }}\n{{ theme.type.end.style }}'));
    assert.equal(r.output, [
      "font-family: 'Example Sans'; font-style: normal; font-weight: normal; text-decoration: none",
      "font-family: 'Example Sans'; font-style: normal; font-weight: normal; text-decoration: none",
    ].join('\n'));
  });
  test('a path to no field, or a loop, is warned about and not inherited', () => {
    const r = render('t/p.html', fontTheme([
      { name: 'a', type: 'font', default: { font: 'A' }, inherited_value: { property_value_paths: { variant: 'theme.type.nope.variant' } } },
      { name: 'b', type: 'color', inherited_value: { property_value_paths: { color: 'theme.type.c.color' } } },
      { name: 'c', type: 'color', inherited_value: { property_value_paths: { color: 'theme.type.b.color' } } },
    ], '{{ theme.type.a.font }}|{{ theme.type.b.css }}'));
    assert.equal(r.output, 'A|');
    const msgs = r.warnings.map((w) => w.message).join('\n');
    assert.match(msgs, /type\.a inherits from theme\.type\.nope\.variant, which isn't a field/);
    assert.match(msgs, /inherits back from it/);
  });
  test('a list of names, or a name with a quote, is left as written; other variants add no weight', () => {
    const r = render('t/p.html', fontTheme([
      { name: 'a', type: 'font', default: { font: 'Example Sans, Arial', variant: 'bold' } },
      { name: 'b', type: 'font', default: { font: "Example's Script" } },
    ], '{{ theme.type.a.style }}\n{{ theme.type.b.styles["font-family"] }}'));
    assert.equal(r.output, "font-family: Example Sans, Arial; font-style: normal; text-decoration: none\nExample's Script");
  });
  test('an empty size leaves font-size out of css', () => {
    const r = render('t/p.html', fontTheme([
      { name: 'a', type: 'font', default: { font: 'Lato', size: { units: 'px', value: null } } },
      { name: 'b', type: 'font', default: { font: 'Lato', size: '', size_unit: 'px' } },
    ], '{{ theme.type.a.css }}|{{ theme.type.b.css }}'));
    assert.equal(r.output, 'font-family: Lato;|font-family: Lato;');
  });
  test('a missing property, a group, or a value of the wrong shape is warned about', () => {
    const r = render('t/p.html', fontTheme([
      body,
      { name: 'a', type: 'font', default: { font: 'A' }, inherited_value: { property_value_paths: { variant: 'theme.type.base.nope' } } },
      { name: 'b', type: 'font', default: { font: 'B' }, inherited_value: { default_value_path: 'theme.type' } },
      { name: 'c', type: 'font', default: { font: 'C' }, inherited_value: { default_value_path: 'theme.type.base.font' } },
    ], '{{ theme.type.a.font }}{{ theme.type.b.font }}{{ theme.type.c.font }}'));
    assert.equal(r.output, 'ABC');
    const msgs = r.warnings.map((w) => w.message).join('\n');
    assert.match(msgs, /type\.base has no nope/);
    assert.match(msgs, /which is a group, not a field/);
    assert.match(msgs, /type\.c inherits its whole value from theme\.type\.base\.font, which isn't an object/);
  });
  // A portal refused a theme whose fields.json had a field named "body".
  test('a theme field HubSpot refuses on upload warns', () => {
    const r = render('t/p.html', fontTheme([{ name: 'body', type: 'font', default: { font: 'A' } }], '{{ theme.type.body.font }}'));
    assert.equal(r.output, 'A');
    assert.match(r.warnings.map((w) => w.message).join('\n'), /won't upload a theme field named "body" \(type\.body\): the upload fails with "field name cannot be 'body'"/);
  });
  test('in a child theme, the warning names the parent\'s fields.json it came from', () => {
    const r = createHublEnvironment({ loader: new MemoryLoader({
      'parent/theme.json': '{"label": "P"}', 'parent/fields.json': JSON.stringify([{ name: 'body', type: 'text', default: 'x' }]),
      'child/theme.json': '{"label": "C", "extends": "parent"}', 'child/p.html': '{{ theme.body }}',
    }) }).getTemplate('child/p.html').renderWithDetails({});
    assert.match(r.warnings.map((w) => w.message).join('\n'), /^parent\/fields\.json: HubSpot won't upload a theme field named "body"/m);
  });
  test('a color can inherit too', () => {
    const r = render('t/p.html', fontTheme([
      { name: 'main', type: 'color', default: { color: '#336699' } },
      { name: 'link', type: 'color', default: { opacity: 50 }, inherited_value: { property_value_paths: { color: 'theme.type.main.color' } } },
    ], '{{ theme.type.link.css }}'));
    assert.equal(r.output, 'rgba(51, 102, 153, 50%)');
  });
});
