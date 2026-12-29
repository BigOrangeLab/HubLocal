// SPDX-License-Identifier: GPL-3.0-or-later
//
// Rendering a page pulled with `content pull` (src/hubl/page.ts): the values
// saved in its editor, its page variables, and its saved drag-and-drop
// layout. The page record below is made up, in the CMS v3 pages API's shape.

import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { createHublEnvironment, FileSystemLoader, MemoryLoader, SqliteContent, SqliteHubDb, SqliteBlog, importContentJson, importBlogJson, findPage } from '../src/index.ts';
import { createDevServer, checkRoutes, type DevServer } from '../src/server/index.ts';
import { outsideThemeProblem } from '../src/hubl/page.ts';

const HERO_FIELDS = [
  { name: 'heading', type: 'text', default: 'Default heading' },
  { name: 'subhead', type: 'text', default: 'Default sub' },
  { name: 'show', type: 'boolean', default: true },
  { name: 'count', type: 'number', default: 1 },
  { name: 'style', type: 'group', children: [
    { name: 'tone', type: 'choice', default: 'light' },
    { name: 'spacing', type: 'group', children: [{ name: 'top', type: 'number', default: 10 }, { name: 'bottom', type: 'number', default: 20 }] },
  ] },
  { name: 'image', type: 'image', default: { src: 'd.png', alt: 'd', width: 100 } },
  { name: 'cta', type: 'link', default: { url: { href: 'https://example.com/d' }, open_in_new_tab: false } },
  { name: 'items', type: 'group', occurrence: { default: 1 }, default: [{ label: 'A' }], children: [{ name: 'label', type: 'text', default: 'L' }, { name: 'check', type: 'boolean', default: true },
    { name: 'opts', type: 'group', children: [{ name: 'on', type: 'boolean', default: true }, { name: 'size', type: 'number', default: 3 }] }] },
  { name: 'body', type: 'richtext', default: '<p>d</p>' },
  { name: 'note', type: 'text', default: 'n' },
];

const FILES: Record<string, string> = {
  'theme/templates/page.html': '{{ page_meta.html_title }}|{{ content.name }}|{{ content.id }}|{{ request.path }}|{{ content.absolute_url }}\n'
    + '{% module "hero" path="../modules/hero" heading="From the tag" subhead="Tag sub" %}\n'
    + '{% text "tagline" value="Tag text" %}\n'
    + '{% module "intro" path="@hubspot/rich_text" html="<p>Tag html</p>" %}\n'
    + '{% dnd_area "main" class="body" %}{% dnd_section %}{% dnd_module path="../modules/card" t="template" %}{% end_dnd_module %}{% end_dnd_section %}{% end_dnd_area %}\n'
    + '{% dnd_area "other" %}{% dnd_section %}{% dnd_module path="../modules/card" t="template" %}{% end_dnd_module %}{% end_dnd_section %}{% end_dnd_area %}',
  'theme/templates/vars.html': '{{ content.name }}|{{ content.html_title }}|{{ content.meta_description }}|{{ content.slug }}|{{ content.id + 1 }}|{{ content.template_path }}|{{ request.domain }}|{{ request.path }}|{{ builtin_body_classes }}|{{ content.widgets.hero.body.heading }}',
  'theme/templates/export.html': '{% module "hero" path="../modules/hero" export_to_template_context=True %}{{ widget_data.hero.heading }}|{{ widget_data.hero.subhead }}',
  'theme/templates/nested.html': '{% module "outer" path="../modules/outer" %}|{% global_partial path="../partials/footer.html" %}|{% include "../partials/inc.html" %}',
  'theme/partials/footer.html': '<!-- templateType: global_partial -->{% module "hero" path="../modules/card" t="global" %}',
  'theme/partials/inc.html': '{% module "inc_card" path="../modules/card" t="included" %}',
  'theme/modules/outer.module/module.html': '{% module "hero" path="../card" t="nested" %}',
  'theme/templates/block.html': '{% module_block module "hero" path="../modules/hero" %}{% module_attribute "heading" %}Attr{% end_module_attribute %}{% module_attribute "subhead" %}Attr sub{% end_module_attribute %}{% end_module_block %}',
  'theme/modules/hero.module/module.html': '{{ module.heading }}|{{ module.subhead }}|{{ module.show }}|{{ module.count + 1 }}|{{ module.style.tone }}/{{ module.style.spacing.top }}/{{ module.style.spacing.bottom }}|{{ module.image.src }}/{{ module.image.alt }}/{{ module.image.width }}|{{ module.cta.url.href }}/{{ module.cta.rel }}|{% for i in module.items %}{{ i.label }}{{ i.check }};{% endfor %}|{{ module.body }}|{{ module.note is none }}',
  'theme/modules/hero.module/fields.json': JSON.stringify(HERO_FIELDS),
  'theme/modules/card.module/module.html': '{{ name }}:{{ module.t }}',
  'theme/modules/card.module/fields.json': '[{ "name": "t", "type": "text", "default": "dt" }, { "name": "u", "type": "text", "default": "du" }]',
  'theme/modules/badge.module/module.html': 'badge:{{ module.t }}',
  'theme/modules/badge.module/fields.json': '[{ "name": "t", "type": "text", "default": "dt" }]',
  'theme/modules/badge.module/meta.json': '{ "label": "Badge", "module_id": 777 }',
};

const widget = (name: string, body: Record<string, unknown>, type = 'module') =>
  ({ body, child_css: {}, css: {}, id: name, label: name, module_id: 1, name, order: 1, styles: {}, type });

const cell = (name: string, x: number, w: number, rows: unknown[], extra: Record<string, unknown> = {}) =>
  ({ cells: [], cssClass: '', cssId: '', cssStyle: '', name, params: { css_class: 'dnd-column' }, rowMetaData: rows.map(() => ({ cssClass: 'dnd-row' })), rows, type: 'cell', w, x, ...extra });
const mod = (name: string, x: number, w: number, params: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
  ({ cells: [], cssClass: '', cssId: '', cssStyle: '', label: name, name, params: { css_class: 'dnd-module', schema_version: 2, ...params }, rowMetaData: [], rows: [], type: 'custom_widget', w, x, ...extra });

const MAIN = {
  cells: [], cssClass: '', cssId: '', cssStyle: '', label: 'Main', name: 'main', params: {}, type: 'cell', w: 12, x: 0,
  rowMetaData: [
    { cssClass: 'dnd-section', styles: { breakpointStyles: { default: { padding: { top: { units: 'px', value: 10 } } } } } },
    { cssClass: 'dnd-section', styles: { breakpointStyles: { default: {} } } },
  ],
  rows: [
    {
      0: cell('cell_1', 0, 6, [{ 0: mod('widget_1', 0, 12, { path: '../modules/card', t: 'saved one' }) }], { styles: { verticalAlignment: 'MIDDLE' } }),
      6: cell('cell_2', 6, 6, [{ 0: mod('widget_2', 0, 12, { module_id: 777, t: 'by id' }) }]),
    },
    {
      0: cell('cell_3', 0, 12, [
        { 0: mod('widget_3', 0, 12, { module_id: 1155639, html: '<p>Rich</p>' }) },
        { 0: mod('widget_4', 0, 12, { module_id: 999 }) },
      ]),
    },
  ],
};

const PAGE = {
  id: '5001', name: 'Sample page', htmlTitle: 'Sample | Example', metaDescription: 'A sample', slug: 'sample',
  url: 'https://www.example.com/sample', templatePath: 'theme/templates/page.html', subcategory: 'site_page',
  state: 'PUBLISHED_OR_SCHEDULED', currentState: 'PUBLISHED', publishDate: '2026-01-02T03:04:05Z',
  widgets: {
    hero: widget('hero', {
      module_id: 123, heading: 'Saved heading', show: false, count: 4, style: { spacing: { top: 5 } }, image: { src: 's.png' },
      cta: { url: { href: 'https://example.com/s' }, open_in_new_tab: true }, items: [{ label: 'X' }, { check: 'false' }], body: '<p>Saved</p>', note: null, t: 'leaked',
    }),
    tagline: widget('tagline', { value: 'Saved text' }, 'text'),
    intro: widget('intro', { html: '<p>Saved html</p>' }),
    inc_card: widget('inc_card', { t: 'saved in include' }),
  },
  widgetContainers: {},
  layoutSections: { main: MAIN },
};

const render = (template: string, page: Record<string, unknown> | null = PAGE, site = {}, vars = {}) =>
  createHublEnvironment({ loader: new MemoryLoader(FILES), page: page ?? undefined, site }).getTemplate(template).renderWithDetails(vars);

describe('a pulled page: module values saved in the editor', () => {
  test('saved values win over the tag, which wins over fields.json; groups merge field by field', () => {
    const r = render('theme/templates/page.html');
    const hero = /hs_cos_wrapper_hero"[^>]*>([^<]*(?:<p>Saved<\/p>)?[^<]*)<\/div>/.exec(r.output)?.[1];
    assert.equal(hero, 'Saved heading|Tag sub|false|5|light/5/20|s.png/d/100|https://example.com/s/noopener|X;false;|<p>Saved</p>|true');
  });
  test('a saved repeater item keeps only the fields it holds; they are still converted by type', () => {
    // A published page showed a boolean defaulting to true reading as false
    // when a saved item lacked it, and the item's other values were used as saved.
    const out = render('theme/templates/page.html', { ...PAGE, widgets: { hero: widget('hero', { items: [{ label: 'Only label' }, { check: 'false', extra: 1 }] }) } }).output;
    assert.match(out, /\|Only label;false;\|/);
    assert.doesNotMatch(out, /Only labeltrue|L(true|false);/);
  });
  test('a group inside a saved repeater item is converted field by field, without defaults; the record isn\'t changed', () => {
    const page = { ...PAGE, widgets: { hero: widget('hero', { items: [{ opts: { on: 'false' } }] }) } };
    const env = createHublEnvironment({ loader: new MemoryLoader({ ...FILES, 't.html': '{% module "hero" path="theme/modules/hero" export_to_template_context=True %}{% set i = widget_data.hero.items[0] %}{{ i.opts.on }}|{{ i.opts.size is none }}{% do i.opts.update({"on": "x"}) %}' }), page });
    assert.equal(env.getTemplate('t.html').renderWithDetails({}).output, 'false|true');
    assert.deepEqual(page.widgets.hero.body, { items: [{ opts: { on: 'false' } }] });
  });
  test('built-in widget tags and @hubspot default modules take saved values too', () => {
    const r = render('theme/templates/page.html');
    assert.match(r.output, /hs_cos_wrapper_tagline"[^>]*>Saved text</);
    assert.match(r.output, /<p>Saved html<\/p>/);
    assert.doesNotMatch(r.output, /Tag html|Tag text/);
  });
  test('a module the page has no values for keeps the tag and defaults', () => {
    const r = render('theme/templates/page.html', { ...PAGE, widgets: {} });
    assert.match(r.output, /From the tag\|Tag sub\|true\|2\|light\/10\/20\|d.png\/d\/100\|https:\/\/example.com\/d\/\|Atrue;\|<p>d<\/p>\|false/);
  });
  test('export_to_template_context and module_block', () => {
    assert.equal(render('theme/templates/export.html').output, 'Saved heading|Default sub');
    assert.match(render('theme/templates/block.html').output, />Saved heading\|Attr sub\|/);
  });
  test('only the page\'s own tags: not one nested in a module.html, nor a global partial\'s; an include\'s are', () => {
    const out = render('theme/templates/nested.html').output;
    assert.match(out, />hero:nested</);
    assert.match(out, />hero:global</);
    assert.match(out, />inc_card:saved in include</);
    assert.doesNotMatch(out, /Saved heading|leaked/);
  });
  test('without a page nothing changes', () => {
    assert.match(render('theme/templates/page.html', null).output, /From the tag\|Tag sub/);
  });
});

// A published page's name, in its meta-field wrapper (checked on published pages, #36).
const NAME = '<span id="hs_cos_wrapper_name" class="hs_cos_wrapper hs_cos_wrapper_meta_field hs_cos_wrapper_type_text" style="" data-hs-cos-general-type="meta_field" data-hs-cos-type="text" >Sample page</span>';

describe('a pulled page: page variables', () => {
  test('content, page_meta and request follow the page', () => {
    assert.equal(render('theme/templates/vars.html').output,
      NAME + '|Sample | Example|A sample|sample|5002|/theme/templates/page.html|www.example.com|/sample|  hs-content-id-5001 hs-site-page hs-page |Saved heading');
    assert.match(render('theme/templates/page.html').output, /^Sample \| Example\|<span[^>]*>Sample page<\/span>\|5001\|\/sample\|https:\/\/www.example.com\/sample\n/);
  });
  test('the site\'s domain, pageType and request.path win; the page wins over the site\'s content', () => {
    const out = render('theme/templates/vars.html', PAGE, { domain: 'local.test', pageType: 'landing', request: { path: '/viewed' }, content: { name: 'Overridden by the page' } }).output;
    assert.equal(out, NAME + '|Sample | Example|A sample|sample|5002|/theme/templates/page.html|local.test|/viewed|  hs-content-id-5001 hs-landing-page hs-page |Saved heading');
  });
  test('the wrapped name acts as the whole span, as on HubSpot; page_meta.name is plain', () => {
    const env = createHublEnvironment({ loader: new MemoryLoader({ ...FILES, 'x.html': '{{ content.name|length }}|{{ content.name == "Sample page" }}|{{ page_meta.name }}|{{ content.name|striptags }}' }), page: PAGE });
    assert.equal(env.getTemplate('x.html').renderWithDetails({}).output, `${NAME.length}|false|Sample page|Sample page`);
    // A content name passed to the render replaces the page's in page_meta too.
    assert.equal(env.getTemplate('x.html').renderWithDetails({ content: { name: 'From context' } }).output.split('|')[2], 'From context');
  });
  test('a content variable passed to the render (--context) still replaces content, as before', () => {
    assert.match(render('theme/templates/vars.html', PAGE, {}, { content: { name: 'From context' } }).output, /^From context\|/);
  });
});

describe('a pulled page: saved drag-and-drop layout', () => {
  const out = render('theme/templates/page.html');
  const area = out.output.slice(out.output.indexOf('<div class="container-fluid body">'), out.output.indexOf('\n', out.output.indexOf('</div>\n</div>\n</div>', out.output.indexOf('container-fluid body')) + 19));
  test('replaces the template\'s layout with the same markup', () => {
    const wrap = (name: string, body: string) => `<div id="hs_cos_wrapper_${name}" class="hs_cos_wrapper hs_cos_wrapper_widget hs_cos_wrapper_type_module" style="" data-hs-cos-general-type="widget" data-hs-cos-type="module">${body}</div>`;
    assert.equal(area,
      '<div class="container-fluid body">\n<div class="row-fluid-wrapper">\n<div class="row-fluid">\n<div class="span12 widget-span widget-type-cell " style="" data-widget-type="cell" data-x="0" data-w="12">\n\n'
      + '<div class="row-fluid-wrapper row-depth-1 row-number-1 dnd-section main-row-0-padding">\n<div class="row-fluid ">\n'
      + '<div class="span6 widget-span widget-type-cell cell_1-vertical-alignment dnd-column" style="" data-widget-type="cell" data-x="0" data-w="6">\n\n'
      + '<div class="row-fluid-wrapper row-depth-1 row-number-2 dnd-row">\n<div class="row-fluid ">\n'
      + '<div class="span12 widget-span widget-type-custom_widget dnd-module" style="" data-widget-type="custom_widget" data-x="0" data-w="12">\n'
      + wrap('widget_1', 'widget_1:saved one')
      + '\n\n</div><!--end widget-span -->\n</div><!--end row-->\n</div><!--end row-wrapper -->\n\n'
      + '</div><!--end widget-span -->\n'
      + '<div class="span6 widget-span widget-type-cell dnd-column" style="" data-widget-type="cell" data-x="6" data-w="6">\n\n'
      + '<div class="row-fluid-wrapper row-depth-1 row-number-3 dnd-row">\n<div class="row-fluid ">\n'
      + '<div class="span12 widget-span widget-type-custom_widget dnd-module" style="" data-widget-type="custom_widget" data-x="0" data-w="12">\n'
      + wrap('widget_2', 'badge:by id')
      + '\n\n</div><!--end widget-span -->\n</div><!--end row-->\n</div><!--end row-wrapper -->\n\n'
      + '</div><!--end widget-span -->\n'
      + '</div><!--end row-->\n</div><!--end row-wrapper -->\n\n'
      + '<div class="row-fluid-wrapper row-depth-1 row-number-4 dnd-section">\n<div class="row-fluid ">\n'
      + '<div class="span12 widget-span widget-type-cell dnd-column" style="" data-widget-type="cell" data-x="0" data-w="12">\n\n'
      + '<div class="row-fluid-wrapper row-depth-1 row-number-5 dnd-row">\n<div class="row-fluid ">\n'
      + '<div class="span12 widget-span widget-type-custom_widget dnd-module" style="" data-widget-type="custom_widget" data-x="0" data-w="12">\n'
      + '<div id="hs_cos_wrapper_widget_3" class="hs_cos_wrapper hs_cos_wrapper_widget hs_cos_wrapper_type_module widget-type-rich_text" style="" data-hs-cos-general-type="widget" data-hs-cos-type="module"><span id="hs_cos_wrapper_widget_3_" class="hs_cos_wrapper hs_cos_wrapper_widget hs_cos_wrapper_type_rich_text" style="" data-hs-cos-general-type="widget" data-hs-cos-type="rich_text"><p>Rich</p></span></div>'
      + '\n\n</div><!--end widget-span -->\n</div><!--end row-->\n</div><!--end row-wrapper -->\n\n'
      + '<div class="row-fluid-wrapper row-depth-1 row-number-6 dnd-row">\n<div class="row-fluid ">\n'
      + '<div class="span12 widget-span widget-type-custom_widget dnd-module" style="" data-widget-type="custom_widget" data-x="0" data-w="12">\n'
      + '<span id="hs_cos_wrapper_widget_4" class="hs_cos_wrapper hs_cos_wrapper_widget hs_cos_wrapper_type_module" style="" data-hs-cos-general-type="widget" data-hs-cos-type="module"><!-- custom widget definition not found (portalId: null, path: null, moduleId: null) --></span>'
      + '\n\n</div><!--end widget-span -->\n</div><!--end row-->\n</div><!--end row-wrapper -->\n\n'
      + '</div><!--end widget-span -->\n'
      + '</div><!--end row-->\n</div><!--end row-wrapper -->\n\n'
      + '</div><!--end widget-span -->\n</div>\n</div>\n</div>');
  });
  test('a module that can\'t be found warns; an area the page has no layout for keeps the template\'s', () => {
    assert.ok(out.warnings.some((w) => /widget_4 has no path, and no module under the root has module_id 999/.test(w.message)));
    assert.equal(out.warnings.filter((w) => /module_id 999/.test(w.message)).length, 1);
    assert.match(out.output, /hs_cos_wrapper_other-module-1"[^>]*>other-module-1:template</);
    assert.doesNotMatch(out.output, /main-module-1/);
  });
  test('saved styles give the template arguments\' classes', () => {
    const styled = structuredClone(MAIN);
    styled.rowMetaData[0].styles = {
      breakpointStyles: { default: { margin: { top: { units: 'px', value: 1 } } }, mobile: { padding: { left: { units: 'px', value: 2 } } } },
      backgroundColor: { r: 1, g: 2, b: 3, a: 1 }, maxWidthSectionCentering: 1200, forceFullWidthSection: false,
    } as never;
    (styled.rows[1][0] as Record<string, unknown>).styles = { backgroundImage: { imageUrl: 'https://example.com/i.png', backgroundSize: 'cover', backgroundPosition: 'center' } };
    ((styled.rows[1][0].rows[0] as Record<string, Record<string, unknown>>)[0]).styles = { flexboxPositioning: 'TOP_CENTER' };
    const html = render('theme/templates/page.html', { ...PAGE, layoutSections: { main: styled } }).output;
    const of = (prefix: string) => [...html.matchAll(/class="([^"]*)"/g)].map((m) => m[1].split(' ')).find((c) => c.some((x) => x.startsWith(prefix)))
      ?.filter((x) => x.startsWith(prefix)).map((x) => x.slice(prefix.length)).sort();
    // Each saved style gives the class its template argument gives; full width false gives none.
    assert.deepEqual(of('main-row-0-'), ['background-color', 'background-layers', 'margin', 'max-width-section-centering', 'padding']);
    assert.deepEqual(of('cell_3-'), ['background-image', 'background-layers']);
    assert.deepEqual(of('widget_3-'), ['flexbox-positioning']);
  });
  // A published page: sections whose default breakpoint had "hidden": false got
  // "-hidden" (shown by a display: block rule in its head); a section without
  // the setting got nothing.
  // (Java HashSet order depends on the names: for an area called dnd_area, the
  // published page had dnd_area-row-1-padding dnd_area-row-1-hidden dnd-section.)
  test('a saved hidden setting gives "-hidden", in HashSet order', () => {
    const area = structuredClone(MAIN);
    area.rowMetaData[0].styles = { breakpointStyles: { default: { hidden: false, padding: { top: { units: 'px', value: 80 } } } } } as never;
    area.rowMetaData[1].styles = { breakpointStyles: { default: { hidden: false } } } as never;
    const html = render('theme/templates/page.html', { ...PAGE, layoutSections: { main: area } }).output;
    assert.match(html, /class="row-fluid-wrapper row-depth-1 row-number-1 main-row-0-hidden dnd-section main-row-0-padding"/);
    assert.match(html, /class="row-fluid-wrapper row-depth-1 row-number-4 main-row-1-hidden dnd-section"/);
  });
});

describe('findPage', () => {
  const store = new SqliteContent(':memory:');
  importContentJson(store, { pages: [
    PAGE,
    { ...PAGE, id: '5002', currentState: 'PUBLISHED_AB_VARIANT', state: 'PUBLISHED_AB_VARIANT' },
    { id: '5003', name: 'Home', slug: '', url: 'https://www.example.com/', templatePath: 'theme/templates/page.html' },
    { id: '5004', name: 'Events', slug: 'events', url: 'https://www.example.com/events', templatePath: 'theme/templates/event.html', dynamicPageHubDbTableId: '10' },
    { id: '5005', name: 'Café', slug: 'café', url: 'https://www.example.com/caf%C3%A9', templatePath: 'theme/templates/page.html' },
  ] });
  test('by id, path, full URL or slug; a published page beats a variant', () => {
    assert.equal(findPage(store, '5003')?.page.name, 'Home');
    assert.equal(findPage(store, '/')?.page.id, '5003');
    for (const ref of ['/sample', 'sample/', 'https://www.example.com/sample?x=1']) {
      const f = findPage(store, ref);
      assert.equal(f?.page.id, '5001', ref);
      assert.deepEqual(f?.others.map((o) => o.id), ['5002']);
    }
    assert.equal(findPage(store, '5003', { ids: false }), null);
    assert.equal(findPage(store, '/caf%C3%A9')?.page.id, '5005');
    assert.equal(findPage(store, '/café')?.page.id, '5005');
    assert.equal(findPage(store, '/nowhere'), null);
  });
  test('a path below a dynamic page is a row of it', () => {
    const f = findPage(store, '/events/boston/keynote');
    assert.equal(f?.page.id, '5004');
    assert.deepEqual(f?.rowPath, ['boston', 'keynote']);
    assert.deepEqual(findPage(store, '/events')?.rowPath, []);
    assert.equal(findPage(store, '/sample/x'), null);
    // Each part is decoded once: an encoded "/" stays in the row's path.
    assert.deepEqual(findPage(store, '/events/a%2Fb')?.rowPath, ['a/b']);
    assert.deepEqual(findPage(store, '/events/x%2541')?.rowPath, ['x%41']);
  });
  test('a dynamic page at the home path doesn\'t claim every URL', () => {
    const s2 = new SqliteContent(':memory:');
    importContentJson(s2, { pages: [{ id: '1', slug: '', url: 'https://www.example.com/', templatePath: 't.html', dynamicPageHubDbTableId: '10' }] });
    assert.equal(findPage(s2, '/')?.page.id, '1');
    assert.equal(findPage(s2, '/anything'), null);
  });
});

// A theme on disk, a database with a page and a dynamic page, for the CLI and the server.
function makeSite(): { dir: string; db: string } {
  const dir = mkdtempSync(join(tmpdir(), 'hublocal-page-'));
  const files: Record<string, string> = {
    ...FILES,
    'theme/templates/event.html': '{{ page_meta.html_title }}|{{ content.name }}|{{ dynamic_page_route_level }}|{{ dynamic_page_hubdb_row.city }}|{{ request.path }}|{% module "hero" path="../modules/hero" %}',
  };
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(join(dir, dirname(f)), { recursive: true });
    writeFileSync(join(dir, f), text);
  }
  const db = join(dir, 'h.sqlite');
  const hubdb = new SqliteHubDb(db);
  hubdb.createTable({ id: 10, name: 'events', columns: [{ name: 'city', type: 'TEXT' }] });
  hubdb.insertRows('events', [{ hs_id: 1, hs_path: 'boston', hs_name: 'Boston', city: 'Boston' }]);
  hubdb.close();
  const content = new SqliteContent(db);
  importContentJson(content, { pages: [
    PAGE,
    { id: '5004', name: 'Events', htmlTitle: 'All events', slug: 'events', url: 'https://www.example.com/events', templatePath: 'theme/templates/event.html', dynamicPageHubDbTableId: '10', widgets: { hero: widget('hero', { heading: 'Event heading' }) } },
    { id: '5006', name: 'Landing', slug: 'landing', url: 'https://www.example.com/landing', templatePath: '@hubspot/growth/templates/home.html' },
  ] });
  content.close();
  return { dir, db };
}

test('hublocal render --page', async () => {
  const { spawnSync } = await import('node:child_process');
  const { dir, db } = makeSite();
  try {
    const cli = join(import.meta.dirname, '..', 'src', 'cli', 'index.ts');
    const run = (...a: string[]) => spawnSync(process.execPath, [cli, 'render', '--root', dir, '--db', db, ...a], { encoding: 'utf8' });
    const byPath = run('--page', '/sample');
    assert.equal(byPath.status, 0, byPath.stderr);
    assert.match(byPath.stdout, /^Sample \| Example\|<span[^>]*>Sample page<\/span>\|5001\|\/sample\|/);
    assert.match(byPath.stdout, /Saved heading\|Tag sub/);
    // A module saved by module_id, found through its meta.json on disk.
    assert.match(byPath.stdout, />badge:by id</);
    assert.equal(run('--page', '5001').stdout, byPath.stdout);
    // Another template, with the page's values.
    assert.match(run('theme/templates/export.html', '--page', 'sample').stdout, /^Saved heading\|Default sub$/);
    // A dynamic page's row, by its URL, or with --hubdb-path; its table is the page's own.
    const row = run('--page', '/events/boston');
    assert.equal(row.status, 0, row.stderr);
    assert.match(row.stdout, /^Boston\|<span[^>]*>Events<\/span>\|1\|Boston\|\/events\/boston\|<div [^>]*>Event heading\|/);
    assert.equal(run('--page', 'events', '--hubdb-path', 'boston').stdout, row.stdout);
    assert.match(run('--page', '/events').stdout, /^All events\|<span[^>]*>Events<\/span>\|0\|\|\/events\|/);
    const missingRow = run('--page', '/events/nowhere');
    assert.equal(missingRow.status, 1);
    assert.match(missingRow.stderr, /no row in HubDB table "events" has the path "nowhere"/);
    assert.match(run('--page', '/nowhere').stderr, /no page with that id or URL path/);
    assert.match(run('--page', 'sample', '--hubdb-path', 'x').stderr, /isn't a HubDB dynamic page/);
    assert.match(spawnSync(process.execPath, [cli, 'render', '--db', db, '--page', 'sample'], { encoding: 'utf8' }).stderr, /give --root/);
    // A page on one of HubSpot's own themes says so, and how to render it anyway.
    const theme = run('--page', '/landing');
    assert.equal(theme.status, 1);
    assert.match(theme.stderr, /uses HubSpot's own theme @hubspot\/growth, which isn't part of your design manager files/);
    const own = run('theme/templates/export.html', '--page', '/landing');
    assert.equal(own.status, 0, own.stderr);
    assert.equal(own.stdout, run('theme/templates/export.html').stdout);
    assert.match(spawnSync(process.execPath, [cli, 'serve', '--root', dir, '--page', 'sample'], { encoding: 'utf8' }).stderr, /--page is for render/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('serve: pulled pages', () => {
  let site: { dir: string; db: string };
  let dev: DevServer;
  let base: string;
  before(async () => {
    site = makeSite();
    dev = createDevServer({
      root: site.dir, reload: false, overlay: false, pages: true,
      routes: { '/by-route': { page: 5001 }, '/other-template': { page: '/sample', template: 'theme/templates/export.html' }, '/gone': { page: 'nope' }, '/row-route': { page: '/events/boston' } },
      env: { providers: { hubdb: new SqliteHubDb(site.db, { readOnly: true }), content: new SqliteContent(site.db, { readOnly: true }) } },
    });
    await new Promise<void>((done) => dev.server.listen(0, '127.0.0.1', () => done()));
    base = `http://127.0.0.1:${(dev.server.address() as AddressInfo).port}`;
  });
  after(async () => { await dev.close(); rmSync(site.dir, { recursive: true, force: true }); });

  test('--pages renders each pulled page at its own path, with request.path the URL', async () => {
    const t = await (await fetch(`${base}/sample`)).text();
    assert.match(t, /^Sample \| Example\|<span[^>]*>Sample page<\/span>\|5001\|\/sample\|/);
    assert.match(t, /Saved heading/);
    assert.match(await (await fetch(`${base}/events/boston`)).text(), /^Boston\|<span[^>]*>Events<\/span>\|1\|Boston\|\/events\/boston\|/);
    assert.match(await (await fetch(`${base}/events`)).text(), /^All events\|<span[^>]*>Events<\/span>\|0\|/);
    const missing = await fetch(`${base}/events/nowhere`);
    assert.equal(missing.status, 404);
    assert.match(await missing.text(), /no row in HubDB table/);
    assert.match(await (await fetch(`${base}/__hublocal`)).text(), /Pulled pages:.*href="\/sample"/s);
    // A page on HubSpot's own theme says so, as render --page does.
    const landing = await fetch(`${base}/landing`);
    assert.equal(landing.status, 404);
    assert.match(await landing.text(), /uses HubSpot&#39;s own theme @hubspot\/growth|uses HubSpot's own theme @hubspot\/growth/);
  });
  test('a route can name a page, and a template to use instead of the page\'s', async () => {
    assert.match(await (await fetch(`${base}/by-route`)).text(), /^Sample \| Example\|<span[^>]*>Sample page<\/span>\|5001\|\/by-route\|/);
    assert.equal(await (await fetch(`${base}/other-template`)).text(), 'Saved heading|Default sub');
    const row = await fetch(`${base}/row-route`);
    assert.equal(row.status, 404);
    assert.match(await row.text(), /is a row of the dynamic page 5004/);
    const gone = await fetch(`${base}/gone`);
    assert.equal(gone.status, 404);
    assert.match(await gone.text(), /page nope isn&#39;t in the database|page nope isn't in the database/);
  });
  test('checkRoutes takes page, with or without a template', () => {
    assert.deepEqual(checkRoutes({ '/a': { page: 1 }, '/b': { page: '/b', template: 't.html' } }), { '/a': { page: 1 }, '/b': { page: '/b', template: 't.html' } });
    assert.throws(() => checkRoutes({ '/a': { page: {} } }), /"page" should be/);
    assert.throws(() => checkRoutes({ '/a': {} }), /should name a template/);
    assert.throws(() => checkRoutes({ '/a': { page: 1, template: 3 } }), /should name a template/);
  });
  test('a blog at "/" still lets pulled pages render at their own paths', async () => {
    const blog = new SqliteBlog();
    importBlogJson(blog, { blogs: [{ id: 1, slug: '' }], posts: [{ id: 2, contentGroupId: '1', name: 'P', slug: 'hello', publishDate: '2026-01-01T00:00:00Z', state: 'PUBLISHED' }] });
    const both = createDevServer({
      root: site.dir, reload: false, overlay: false, pages: true,
      routes: { '/': { template: 'theme/templates/export.html', blog: 'default' } },
      env: { providers: { hubdb: new SqliteHubDb(site.db, { readOnly: true }), content: new SqliteContent(site.db, { readOnly: true }), blog } },
    });
    await new Promise<void>((done) => both.server.listen(0, '127.0.0.1', () => done()));
    const at = `http://127.0.0.1:${(both.server.address() as AddressInfo).port}`;
    try {
      assert.match(await (await fetch(`${at}/sample`)).text(), /^Sample \| Example\|<span[^>]*>Sample page<\/span>\|5001\|\/sample\|/);
      // A path that's neither still says why it's a 404.
      const none = await fetch(`${at}/nothing-here`);
      assert.equal(none.status, 404);
      assert.match(await none.text(), /under the blog at \/.*no published post/);
    } finally { await both.close(); }
  });
});

test('FileSystemLoader.list follows links inside the root, once', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hublocal-list-'));
  try {
    mkdirSync(join(dir, 'theme/modules/a.module'), { recursive: true });
    writeFileSync(join(dir, 'theme/modules/a.module/meta.json'), '{}');
    mkdirSync(join(dir, '.hidden'));
    writeFileSync(join(dir, '.hidden/x'), '');
    symlinkSync(join(dir, 'theme'), join(dir, 'linked'));
    symlinkSync(dir, join(dir, 'theme/loop'));
    const outside = mkdtempSync(join(tmpdir(), 'hublocal-out-'));
    writeFileSync(join(outside, 'secret.json'), '{}');
    symlinkSync(outside, join(dir, 'out'));
    try {
      assert.deepEqual(new FileSystemLoader(dir).list(), ['linked/modules/a.module/meta.json']);
    } finally { rmSync(outside, { recursive: true, force: true }); }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// Published pages gave these id-only modules HubSpot's markup for the spacer,
// divider, form and header.
test('default modules saved by module_id alone: spacer, divider, form and header', () => {
  const area = { ...MAIN, rows: [{ 0: cell('cell_9', 0, 12, [
    { 0: mod('widget_s', 0, 12, { module_id: 1847337 }) },
    { 0: mod('widget_d', 0, 12, { module_id: 8247500 }) },
    { 0: mod('widget_f', 0, 12, { module_id: 1155238 }) },
    { 0: mod('widget_h', 0, 12, { module_id: 1155826, value: 'Saved header' }) },
  ]) }], rowMetaData: [{ cssClass: 'dnd-section' }] };
  const r = render('theme/templates/page.html', { ...PAGE, layoutSections: { main: area } });
  assert.match(r.output, /<div id="hs_cos_wrapper_widget_s" class="hs_cos_wrapper hs_cos_wrapper_widget hs_cos_wrapper_type_module widget-type-space"[^>]*><span class="hs-horizontal-spacer"><\/span><\/div>/);
  assert.match(r.output, /<div id="hs_cos_wrapper_widget_d" class="hs_cos_wrapper hs_cos_wrapper_widget hs_cos_wrapper_type_module"[^>]*>\n{8}<hr><\/div>/);
  assert.match(r.output, /<div id="hs_cos_wrapper_widget_f" class="hs_cos_wrapper hs_cos_wrapper_widget hs_cos_wrapper_type_module widget-type-form"/);
  assert.match(r.output, /<div id="hs_cos_wrapper_widget_h" class="[^"]*widget-type-header"[^>]*>[\s\S]*?<h1>Saved header<\/h1>/);
  // Only the form, which HubLocal shows as a placeholder, warns (the shared
  // fixture's field named "body" warns too, from fields.json).
  const ours = r.warnings.filter((w) => !/won't upload a field/.test(w.message));
  assert.equal(ours.length, 1);
  assert.match(ours[0].message, /^dnd_module "widget_f": HubLocal doesn't render @hubspot\/form/);
});

test('a module under the root with the same module_id wins over a default module', () => {
  const files = { ...FILES, 'theme/modules/spacer.module/meta.json': '{"module_id": 1847337}', 'theme/modules/spacer.module/module.html': 'my spacer', 'theme/modules/spacer.module/fields.json': '[]' };
  const area = { ...MAIN, rows: [{ 0: cell('cell_9', 0, 12, [{ 0: mod('widget_s', 0, 12, { module_id: 1847337 }) }]) }], rowMetaData: [{ cssClass: 'dnd-section' }] };
  const out = createHublEnvironment({ loader: new MemoryLoader(files), page: { ...PAGE, layoutSections: { main: area } } }).getTemplate('theme/templates/page.html').render({});
  assert.match(out, /id="hs_cos_wrapper_widget_s"[^>]*>my spacer</);
});

test('outsideThemeProblem names the theme a template comes from', () => {
  assert.match(outsideThemeProblem('@hubspot/growth/templates/home.html')!, /^the page uses HubSpot's own theme @hubspot\/growth, which/);
  assert.match(outsideThemeProblem('@marketplace/Vendor/Theme/templates/a.html')!, /^the page uses a marketplace theme @marketplace\/Vendor\/Theme, which/);
  assert.match(outsideThemeProblem('@hubspot/home.html')!, /^the page uses HubSpot's own theme, which isn't part of your design manager files, so @hubspot\/home.html isn't/);
  assert.equal(outsideThemeProblem('theme/templates/page.html'), null);
});
