// SPDX-License-Identifier: GPL-3.0-or-later
//
// Navigation menus (src/hubl/menus.ts), following the menus case in
// oracle/hubspot-cases.json.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHublEnvironment, MemoryLoader } from '../src/index.ts';
import { checkSiteConfig } from '../src/hubl/site.ts';

const flat = ['Home', 'Products', 'Pricing', 'Blog', 'Company'].map((label) => ({ label }));
const nested = {
  id: 77,
  items: [
    { label: 'Home', url: '/' },
    { label: 'Products', url: '/products/', children: [{ label: 'A & B', url: 'https://www.example.com/products/a?x=1', linkTarget: '_blank' }, { label: 'C', url: '/products/c' }] },
  ],
};
const render = (t: string, site: Record<string, unknown> = {}) =>
  createHublEnvironment({ loader: new MemoryLoader({ 'p.html': t }), site: { menus: { default: flat, main: nested }, ...site } }).getTemplate('p.html').renderWithDetails({});

describe('menu()', () => {
  test('a root node whose children are the items, printed as on HubSpot', () => {
    const r = render("{% set m = menu('default') %}{{ m }}\n{{ m.children[0] }}\n{{ m.level }}|{{ m.children[0].level }}|{{ type(m) }}|{{ type(m.children) }}|{{ m.children|map(attribute='label')|join(',') }}");
    assert.equal(r.output,
      'PageTreeNode{label=null, url=null, children=Products, Company, Pricing, Home, Blog, activeBranch=false, activeNode=false, level=0, pageTitle=null, pageId=null, slug=null, linkTarget=null}\n' +
      'PageTreeNode{label=Home, url=, children=, activeBranch=false, activeNode=false, level=1, pageTitle=null, pageId=null, slug=null, linkTarget=null}\n' +
      '0|1|unknown|list|Home,Products,Pricing,Blog,Company');
    assert.deepEqual(r.warnings, []);
  });
  test('names ignore case; ids work too', () => {
    assert.equal(render("{{ menu('DEFAULT').children|length }}|{{ menu(77).children|length }}|{{ menu('77').children[1].label }}").output, '5|2|Products');
  });
  test('an unknown menu is an empty root, with a warning', () => {
    const r = render("{{ menu('nosuch') }}");
    assert.match(r.output, /^PageTreeNode\{label=null, url=null, children=, .*level=null,/);
    assert.match(r.warnings[0].message, /no menu "nosuch".*site config/);
    assert.match(render('{{ menu() }}').warnings[0].message, /needs a menu name/);
  });
  test('active items follow request.path', () => {
    const r = render("{% for c in menu('main').children %}{{ c.label }}:{{ c.activeNode }}/{{ c.activeBranch }}{% for g in c.children %} {{ g.label }}:{{ g.activeNode }}/{{ g.activeBranch }}{% endfor %};{% endfor %}", { domain: 'www.example.com', request: { path: '/products/a/' } });
    assert.equal(r.output, 'Home:false/false;Products:false/true A & B:true/true C:false/false;');
  });
  test('links to other hosts, queries, anchors and relative paths are never active', () => {
    const menus = { m: [{ label: 'Ext', url: 'https://docs.example.com/' }, { label: 'Q', url: '?a=1' }, { label: 'H', url: '#top' }, { label: 'R', url: 'about' }, { label: 'P', url: '//www.example.com/' }] };
    const r = render("{% for c in menu('m').children %}{{ c.label }}:{{ c.activeNode }};{% endfor %}", { menus, domain: 'www.example.com', request: { path: '/' } });
    assert.equal(r.output, 'Ext:false;Q:false;H:false;R:false;P:true;');
    const ctx = createHublEnvironment({ loader: new MemoryLoader({ 'p.html': "{{ menu('m').children[0].activeNode }}" }), site: { menus: { m: [{ label: 'X', url: '/x' }] } } }).getTemplate('p.html').renderWithDetails({ request: { path: '/x' } });
    assert.equal(ctx.output, 'true');
  });
  test('stand-in ids skip given ones, and a name wins over an id', () => {
    const menus = { b: [{ label: 'B' }], a: { id: 1, items: [{ label: 'A' }] }, main: [{ label: 'Main' }], '2': [{ label: 'Two' }] };
    const r = render("{{ menu(1).children[0].label }}|{{ menu('2').children[0].label }}|{{ menu('b').children[0].label }}|{% menu 'x' site_map_name='b' %}", { menus });
    assert.match(r.output, /^A\|Two\|B\|/);
    assert.doesNotMatch(r.output, /data-menu-id="1"/);
  });
  test('menus: null in the library API is no menus', () => {
    const r = render("{{ menu('x').level }}", { menus: null });
    assert.equal(r.output, '');
  });
  test('pprint and tojson', () => {
    const r = render("{{ menu('default').children[0]|pprint }}\n{{ menu('default').children[0]|tojson }}");
    const [pp, json] = r.output.split('\n');
    assert.match(pp, /^\(PageTreeNode: PageTreeNode\{label=Home,/);
    const o = JSON.parse(json);
    assert.equal(o.label, 'Home');
    assert.equal(o.nodeType, 3);
    assert.deepEqual(o.children, []);
  });
});

describe('{% menu %}', () => {
  test('flat menu markup, as on HubSpot', () => {
    const r = render("{% menu \"c1\" site_map_name='default', flyouts=false, flow='vertical' %}");
    assert.equal(r.output,
      '<span id="hs_cos_wrapper_c1" class="hs_cos_wrapper hs_cos_wrapper_widget hs_cos_wrapper_type_menu" style="" data-hs-cos-general-type="widget" data-hs-cos-type="menu"><div id="hs_menu_wrapper_c1" class="hs-menu-wrapper active-branch no-flyouts hs-menu-flow-vertical" role="navigation" data-sitemap-name="default" data-menu-id="1" aria-label="Navigation Menu">\n <ul role="menu">\n' +
      flat.map((i) => `  <li class="hs-menu-item hs-menu-depth-1" role="none"><a href="javascript:;" role="menuitem">${i.label}</a></li>\n`).join('') +
      ' </ul>\n</div></span>');
  });
  test('no name: the id is menu_<id>; no site_map_name: the default menu', () => {
    const r = render("{% menu site_map_name='main' %}|{% menu \"x\" %}");
    assert.match(r.output, /id="hs_cos_wrapper_menu_77".*data-menu-id="77"/);
    assert.match(r.output, /id="hs_menu_wrapper_x".*data-sitemap-name="default"/);
  });
  test('nested items, links, targets, active classes and max_levels', () => {
    const r = render("{% menu \"m\" site_map_name='main' %}", { request: { path: '/products/c' } });
    assert.match(r.output, /<li class="hs-menu-item hs-menu-depth-1 hs-item-has-children active-branch" role="none"><a href="\/products\/" aria-haspopup="true" aria-expanded="false" role="menuitem">Products<\/a>\n   <ul role="menu" class="hs-menu-children-wrapper">\n/);
    assert.match(r.output, /<a href="https:\/\/www\.example\.com\/products\/a\?x=1" target="_blank" role="menuitem">A &amp; B<\/a>/);
    assert.match(r.output, /hs-menu-depth-2 active-branch active" role="none"><a href="\/products\/c"/);
    const one = render("{% menu \"m\" site_map_name='main', max_levels=1 %}");
    assert.doesNotMatch(one.output, /depth-2|has-children/);
  });
  test('max_levels defaults to 2; bad values warn and use 2', () => {
    const deep = { d: [{ label: 'L1', children: [{ label: 'L2', children: [{ label: 'L3' }] }] }] };
    assert.doesNotMatch(render("{% menu 'x' site_map_name='d' %}", { menus: deep }).output, /L3/);
    assert.match(render("{% menu 'x' site_map_name='d', max_levels=3 %}", { menus: deep }).output, /depth-3[^>]*><a[^>]*>L3/);
    for (const bad of ['0', '-1', "'2abc'", '1.9']) {
      const r = render(`{% menu 'x' site_map_name='d', max_levels=${bad} %}`, { menus: deep });
      assert.doesNotMatch(r.output, /L3/);
      assert.match(r.warnings[0].message, /max_levels/);
    }
  });
  test('id= picks by id only; the sitemap name stays "default", as on a published page', () => {
    const r = render("{% menu 'x' id=77 %}|{% menu 'y' id='main' %}");
    assert.match(r.output, /data-sitemap-name="default" data-menu-id="77"/);
    assert.match(r.output, /Menu Item 1/);
    assert.match(r.warnings[0].message, /with id "main"/);
    assert.match(render("{% menu 'x' id=77, site_map_name='other' %}").output, /data-sitemap-name="other" data-menu-id="77"/);
  });
  test('HubL inside a quoted argument is rendered', () => {
    const r = render(`{% set m = 77 %}{% set n = "z" %}{% menu "{{ n }}" id="{{ m }}" flow="{{ 'vertical' }}" %}`);
    assert.match(r.output, /id="hs_cos_wrapper_z"/);
    assert.match(r.output, /hs-menu-flow-vertical" role="navigation" data-sitemap-name="default" data-menu-id="77"/);
    assert.equal(r.warnings.length, 0);
  });
  test('the tag escapes its name, flow and site_map_name', () => {
    const r = render(`{% menu 'a"b<x>' site_map_name='main', flow='h"><s>' %}`);
    assert.match(r.output, /id="hs_cos_wrapper_a&quot;b&lt;x&gt;"/);
    assert.match(r.output, /hs-menu-flow-h&quot;&gt;&lt;s&gt;"/);
    assert.equal(render("{{ menu('__proto__').level }}|{{ menu('constructor').level }}").output, '|');
  });
  test('an unknown menu shows the placeholder, with a warning', () => {
    const r = render("{% menu \"b1\" site_map_name='nosuch' %}");
    assert.match(r.output, /data-sitemap-name="default_horizontal_menu_html"[\s\S]*Menu Item 4[\s\S]*<\/div>\n<\/span>$/);
    assert.match(r.warnings[0].message, /placeholder/);
  });
});

test('checkSiteConfig checks menus', () => {
  assert.throws(() => checkSiteConfig({ menus: [] }), /"menus" should be an object/);
  assert.throws(() => checkSiteConfig({ menus: { main: 'x' } }), /menu "main"/);
  assert.throws(() => checkSiteConfig({ menus: { main: [{ label: 1 }] } }), /"label"/);
  assert.throws(() => checkSiteConfig({ menus: { main: { id: 'a', items: [] } } }), /"id"/);
  assert.throws(() => checkSiteConfig({ menus: { main: [{ label: 'a', children: [{ url: 2 }] }] } }), /children of "a"/);
  assert.doesNotThrow(() => checkSiteConfig({ menus: { main: nested, default: flat } }));
});

describe('tags with no name inside a module', () => {
  // A published page: both nameless {% menu %} tags in a module named "footer"
  // were hs_cos_wrapper_footer_, and so was a nameless {% form %}.
  const files = {
    'theme/modules/footer.module/fields.json': JSON.stringify([
      { name: 'main_menu', label: 'Main', type: 'menu', default: 77 },
      { name: 'legal_menu', label: 'Legal', type: 'menu' },
    ]),
    'theme/modules/footer.module/module.html':
      '{% menu id="{{ module.main_menu }}" %}|{% menu id="{{ module.legal_menu }}" %}|{% form form_to_use="x" %}|{% text value="t" %}|{% menu "own" site_map_name="main" %}',
    'theme/page.html': '{% module "footer" path="./modules/footer" %}|{% menu id=77 %}|{% form %}|{% text value="t" %}',
  };
  const r = createHublEnvironment({ loader: new MemoryLoader(files), site: { menus: { default: flat, main: nested } } })
    .getTemplate('theme/page.html').renderWithDetails({});
  const ids = [...r.output.matchAll(/<span id="hs_cos_wrapper_([^"]*)"[^>]*hs_cos_wrapper_type_(\w+)/g)].map((m) => `${m[1]}:${m[2]}`);
  test('take the module name and "_"', () => {
    // A named tag gets the module's name first too (named_tags_in_module, menu_nameless_in_module).
    assert.deepEqual(ids.slice(0, 5), ['footer_:menu', 'footer_:menu', 'footer_:form', 'footer_:text', 'footer_own:menu']);
    assert.match(r.output, /<div id="hs_menu_wrapper_footer_" [^>]*data-sitemap-name="default" data-menu-id="77"/);
    // The second menu field is empty, so that menu is the placeholder.
    assert.match(r.output, /data-sitemap-name="default_horizontal_menu_html"/);
    // Only the page's own nameless text tag warns.
    assert.equal(r.warnings.filter((w) => /needs a name/.test(w.message)).length, 1);
  });
  test('a menu warning keeps the tag\'s line and names the HubL it came from', () => {
    const e = createHublEnvironment({ loader: new MemoryLoader({
      'theme/modules/f.module/fields.json': JSON.stringify([{ name: 'm', label: 'M', type: 'menu' }]),
      'theme/modules/f.module/module.html': 'a\nb\n{% menu id="{{ module.m }}" %}',
      'theme/page.html': '{% module "f" path="./modules/f" %}',
    }), site: { menus: { default: flat } } });
    const w = e.getTemplate('theme/page.html').renderWithDetails({}).warnings.filter((x) => /found no menu/.test(x.message));
    assert.equal(w.length, 1);
    assert.equal(w[0].line, 3);
    assert.match(w[0].message, /with id "" \(from \{\{ module\.m \}\}\)/);
  });
  test('outside a module they keep their own defaults', () => {
    assert.deepEqual(ids.slice(5), ['menu_77:menu', ':form', ':text']);
  });
});
