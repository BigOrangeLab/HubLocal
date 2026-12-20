// SPDX-License-Identifier: GPL-3.0-or-later
//
// HubSpot's built-in widget tags (src/hubl/widgets.ts), following the widget_*
// cases in oracle/hubspot-cases.json.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHublEnvironment, MemoryLoader } from '../src/index.ts';

const render = (t: string, ctx: Record<string, unknown> = {}) =>
  createHublEnvironment({ loader: new MemoryLoader({ p: t }) }).getTemplate('p').renderWithDetails(ctx);
const unwrap = (s: string) => s.replace(/<span id="hs_cos_wrapper_(\w*)" class="hs_cos_wrapper hs_cos_wrapper_widget hs_cos_wrapper_type_(\w+)" style="" data-hs-cos-general-type="widget" data-hs-cos-type="\2">/g, '<W:$1:$2>');

test('widget tags: bodies and wrappers', () => {
  const r = render('{% text "t" value="a &amp; &copy; <i>x</i>" %}|{% header "h" value="H", header_tag="h3" %}|{% image "i" src="https://e.com/a.png", alt="A", width=10, height=20 %}|{% linked_image "l" src="s.png", link="https://e.com", target="_blank" %}|{% boolean "b" value=True %}');
  assert.equal(unwrap(r.output),
    '<W:t:text>a &amp; © <i>x</i></span>|<W:h:header><h3>H</h3></span>|<W:i:image><img src="https://e.com/a.png" class="hs-image-widget " style="width:10px;border-width:0px;border:0px;" width="10" alt="A" title="A"></span>|' +
    '<W:l:linked_image><a href="https://e.com" target="_blank" id="hs-link-l" rel="noopener" style="border-width:0px;border:0px;"><img src="s.png" class="hs-image-widget " style="border-width:0px;border:0px;" alt="" title=""></a></span>|<W:b:boolean>true</span>');
});

test('widget tags: argument values, no_wrapper and export_to_template_context', () => {
  const r = render('{% set v = "dyn" %}{% text "a" value="{{ v }}" %}|{% text "b" value=v, no_wrapper=True %}|{% rich_text "c" html="<p>x</p>", export_to_template_context=True %}[{{ widget_data.c.html }}|{{ widget_data.c.content_editable_values }}|{{ widget_data.c.parent_widget_container }}]');
  assert.equal(unwrap(r.output), '<W:a:text>dyn</span>|v|[<p>x</p>|[html]|]');
});

test('server-rendered tags give a marked placeholder and a warning', () => {
  const r = render('{% form "f" form_to_use="123" %}');
  assert.equal(unwrap(r.output), '<W:f:form><div class="hublocal-placeholder" data-tag="form">form &quot;f&quot;</div></span>');
  assert.equal(r.warnings.length, 1);
});

test('widget tags: escaped text, numeric widths, header tags, booleans, ids and argument parsing', () => {
  const r = render('{% text "t" value="&lt;b&gt;x&lt;/b&gt; &eacute; &AMP; &foo; &nbsp; a < b > c" %}|{% image "i" src="a.png", width="1;x" %}|{% header "h" value="y", header_tag="h1 x" %}|{% boolean "b" value="no" %}|{% boolean "c" %}|{% text "n{{ 1 }}" value="v" %}|{% text "r" value="x" value="y" %}|{% text "j" junk value="y" %}');
  assert.equal(unwrap(r.output),
    '<W:t:text>&lt;b&gt;x&lt;/b&gt; é &amp; &amp;foo; &nbsp; a &lt; b &gt; c</span>|<W:i:image><img src="a.png" class="hs-image-widget " style="border-width:0px;border:0px;" alt="" title=""></span>|<W:h:header><h1 x>y</h1></span>|' +
    '<W:b:boolean>false</span>|<W:c:boolean>false</span>|<W:n_1_:text>v</span>|<W:r:text>y</span>|<W:j:text></span>');
  assert.ok(r.warnings.some((w) => /"junk value=\"y\"" isn't key=value/.test(w.message)));
});

test('@hubspot modules: module div around the widget span, with defaults', () => {
  const div = (name: string, type: string | null) => `<div id="hs_cos_wrapper_${name}" class="hs_cos_wrapper hs_cos_wrapper_widget hs_cos_wrapper_type_module${type ? ` widget-type-${type}` : ''}" style="" data-hs-cos-general-type="widget" data-hs-cos-type="module">`;
  assert.equal(unwrap(render('{% module "m" path="@hubspot/rich_text" html="<p>Hi</p>" %}').output), `${div('m', 'rich_text')}<W:m_:rich_text><p>Hi</p></span></div>`);
  assert.equal(unwrap(render('{% module "m" path="@hubspot/text" %}').output), `${div('m', 'text')}<W:m_:text>Some additional information in one line</span></div>`);
  assert.equal(unwrap(render('{% module "m" path="@hubspot/header" header_tag="h3" %}').output), `${div('m', 'header')}\n\n\n\n<W:m_:header><h3>A clear and bold heading</h3></span></div>`);
  assert.match(render('{% module "m" path="@hubspot/rich_text" %}').output, /Something Powerful/);
  assert.equal(unwrap(render('{% module "m" path="@hubspot/rich_text", html="x", no_wrapper=True %}').output), '<W:m_:rich_text>x</span>');
});
test('@hubspot image modules read img, ignore src and target, default to a placeholder', () => {
  const out = render('{% module "m" path="@hubspot/linked_image" img={"src": "https://e.test/a.png", "alt": "A"} link="https://e.test" target="_blank" src="ignored" %}').output;
  assert.match(out, /<a href="https:\/\/e\.test" target="_parent" id="hs-link-m_" style="border-width:0px;border:0px;"><img src="https:\/\/e\.test\/a\.png" class="hs-image-widget " style="width:200px;border-width:0px;border:0px;" width="200" alt="A" title="A"><\/a>/);
  assert.match(render('{% module "m" path="@hubspot/image" src="x" %}').output, /placeholder_200x200\.png.*alt="placeholder_200x200"/);
});
test('@hubspot raw_html renders empty; server modules show a placeholder; unknown ones are missing', () => {
  const raw = render('{% module "m" path="@hubspot/raw_html" value="<b>x</b>" %}');
  assert.equal(raw.output, '<div id="hs_cos_wrapper_m" class="hs_cos_wrapper hs_cos_wrapper_widget hs_cos_wrapper_type_module" style="" data-hs-cos-general-type="widget" data-hs-cos-type="module"></div>');
  assert.match(raw.warnings[0].message, /renders @hubspot\/raw_html empty/);
  const form = render('{% module "m" path="@hubspot/form" %}');
  assert.match(form.output, /widget-type-form.*hublocal-placeholder/);
  assert.match(form.warnings[0].message, /portal data/);
  const nope = render('{% module "m" path="@hubspot/nope" %}');
  assert.match(nope.output, /custom widget definition not found/);
  assert.match(nope.warnings[0].message, /no default module @hubspot\/nope/);
});
test('@hubspot modules: export, img merging, inherited names, ids and tag names (review follow-ups)', () => {
  const ex = render('{% module "e" path="@hubspot/rich_text" html="X" export_to_template_context=True %}[{{ widget_data.e.html }}|{{ widget_data.e.type }}]');
  assert.equal(ex.output, '[X|module]');
  assert.equal(render('{% module "e" path="@hubspot/image" img={"alt": "A"} export_to_template_context=True %}{{ widget_data.e.img.alt }}|{{ widget_data.e.img.width }}').output, 'A|200');
  assert.match(render('{% module "i" path="@hubspot/image" img={"src": "a.png"} %}').output, /src="a\.png".*width="200" alt="placeholder_200x200"/);
  assert.match(render('{% module "i" path="@hubspot/image" img={} %}').output, /placeholder_200x200\.png/);
  assert.doesNotMatch(render('{% module "i" path="@hubspot/image" img={"src": "a.png", "width": "50%"} %}').output, /[" ]width[=:]/);
  assert.doesNotMatch(render('{% module "i" path="@hubspot/image" img="https://x/a.png" %}').output, /<img/);
  for (const id of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
    assert.match(render(`{% module "r" path="@hubspot/${id}" %}`).output, /custom widget definition not found/);
  }
  assert.match(render('{% module "my-mod" path="@hubspot/rich_text" html="x" %}').output, /id="hs_cos_wrapper_my-mod_"/);
  assert.match(render('{% module "d" path="@hubspot/divider" %}').output, /\n<hr><\/div>$/);
  assert.deepEqual(render('{% module "d" path="@hubspot/divider" %}').warnings, []);
  assert.match(render('{% module_block module "b" path="@hubspot/raw_html" %}{% end_module_block %}').warnings[0].message, /^module_block "b"/);
});
test('@hubspot modules warn about arguments HubLocal ignores', () => {
  assert.match(render('{% module "c" path="@hubspot/cta" guid="abc" %}').warnings[0].message, /default markup only, so guid is ignored/);
  assert.match(render('{% module "i" path="@hubspot/image" src="x.png" target="_blank" %}').warnings[0].message, /ignores src, target.*target="_parent"/);
  assert.deepEqual(render('{% module "i" path="@hubspot/image" img={"src": "a.png"} no_wrapper=True %}').warnings, []);
  assert.equal(render('{% module "e" path="@hubspot/text" value="V" export_to_template_context=True %}{{ widget_data.e.export_to_template_context is defined }}').output, 'false');
});
test('widget_block renders the widget with widget_attribute values; cta() renders nothing', () => {
  assert.equal(unwrap(render('{% widget_block rich_text "wb" overrideable=True, label="R" %}{% widget_attribute "html" %}<p>Hi</p>{% end_widget_attribute %}{% end_widget_block %}').output), '<W:wb:rich_text><p>Hi</p></span>');
  assert.equal(unwrap(render('{% widget_block text "wt" %}{% widget_attribute "value" %}V{% end_widget_attribute %}{% end_widget_block %}').output), '<W:wt:text>V</span>');
  assert.equal(unwrap(render('{% widget_block rich_text "we" %}{% end_widget_block %}').output), '<W:we:rich_text></span>');
  const bad = render('{% widget_block nope "x" %}{% end_widget_block %}|{% widget_attribute "html" %}x{% end_widget_attribute %}');
  assert.equal(bad.output, '|');
  assert.match(bad.warnings[0].message, /isn't a widget type/);
  assert.match(bad.warnings[1].message, /only works inside a widget_block/);
  const c = render('[{{ cta("abc") }}]');
  assert.equal(c.output, '[]');
  assert.match(c.warnings[0].message, /CTAs/);
});

test('widget_block: no_wrapper, export, tag-vs-attribute, attribute aliases, server types (review follow-ups)', () => {
  const WA = (f: string, v: string) => `{% widget_attribute "${f}" %}${v}{% end_widget_attribute %}`;
  assert.equal(render(`{% widget_block rich_text "x" no_wrapper=True %}${WA('html', 'a')}{% end_widget_block %}`).output, 'a');
  assert.equal(render(`{% widget_block rich_text "x" export_to_template_context=True %}${WA('html', 'a')}{% end_widget_block %}[{{ widget_data.x.html }}]`).output, '[a]');
  const prec = render(`{% widget_block rich_text "x" html="tag" %}${WA('html', 'attr')}{% end_widget_block %}`);
  assert.match(prec.output, />tag<\/span>$/);
  assert.match(prec.warnings[0].message, /the tag sets html/);
  assert.match(render('{% widget_block rich_text "x" %}{% module_attribute "html" %}MA{% end_module_attribute %}{% end_widget_block %}').output, />MA<\/span>$/);
  const form = render('{% widget_block form "f" %}{% end_widget_block %}');
  assert.match(form.output, /type_form.*hublocal-placeholder/);
  assert.match(render('[{{ cta(guid="a") }}]').warnings[0].message, /^cta\("a"\)/);
});

// A published page: the Contact Us module's
// {% inline_rich_text field="text_after_form" value="{{ module.text_after_form }}" %}
// printed its rich text as saved, in a <div> naming the field, with the module's id.
test('inline_rich_text prints the value in a div that names the field', () => {
  const env = createHublEnvironment({ loader: new MemoryLoader({
    'theme/modules/contact.module/module.html': '<p>{% inline_rich_text field="text_after_form" value="{{ module.text_after_form }}" %}</p>',
    'theme/modules/contact.module/fields.json': JSON.stringify([{ name: 'text_after_form', label: 'After', type: 'richtext', default: '<span style="color: #333333;">A &amp; B</span>' }]),
  }) });
  const r = env.fromString('{% module "widget_17" path="./modules/contact" %}', 'theme/page.html').renderWithDetails({});
  assert.match(r.output, /<p><div id="hs_cos_wrapper_widget_17_" class="hs_cos_wrapper hs_cos_wrapper_widget hs_cos_wrapper_type_inline_rich_text" style="" data-hs-cos-general-type="widget" data-hs-cos-type="inline_rich_text" data-hs-cos-field="text_after_form"><span style="color: #333333;">A &amp; B<\/span><\/div><\/p>/);
  assert.deepEqual(r.warnings, []);
});

test('inline_rich_text outside a module, and without a field', () => {
  const r = createHublEnvironment().fromString('{% inline_rich_text field="a\\"b" value="<b>x</b>" %}|{% inline_rich_text value="y" %}').renderWithDetails({});
  assert.equal(r.output, '<div id="hs_cos_wrapper_" class="hs_cos_wrapper hs_cos_wrapper_widget hs_cos_wrapper_type_inline_rich_text" style="" data-hs-cos-general-type="widget" data-hs-cos-type="inline_rich_text" data-hs-cos-field="a&quot;b"><b>x</b></div>'
    + '|<div id="hs_cos_wrapper_" class="hs_cos_wrapper hs_cos_wrapper_widget hs_cos_wrapper_type_inline_rich_text" style="" data-hs-cos-general-type="widget" data-hs-cos-type="inline_rich_text" data-hs-cos-field="">y</div>');
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0].message, /inline_rich_text needs the field/);
  const typo = createHublEnvironment().fromString('{% inline_rich_text field="t" html="x" %}').renderWithDetails({});
  assert.match(typo.warnings[0].message, /inline_rich_text "t" has no value/);
});

// A published page: saved rich text in an @hubspot/rich_text module lost the
// {{ include_custom_fonts(...) }} call HubSpot's editor had written into it.
test('HubL in a saved @hubspot/rich_text html is rendered, once', () => {
  const page = { widgets: { m: { body: { html: '<h2>Why?</h2>{{ include_custom_fonts({"Example Sans": ["Bold"]}) }}<p>{{ who }}</p>' } }, bad: { body: { html: '<p>{{ 1 +</p>' } } } };
  const r = createHublEnvironment({ page }).fromString('{% set who = "us" %}{% module "m" path="@hubspot/rich_text" no_wrapper=True %}|{% module "bad" path="@hubspot/rich_text" no_wrapper=True %}', 'page.html').renderWithDetails({});
  assert.equal(unwrap(r.output), '<W:m_:rich_text><h2>Why?</h2><p>us</p></span>|<W:bad_:rich_text><p>{{ 1 +</p></span>');
  assert.deepEqual(r.warnings.map((w) => /include_custom_fonts|it is printed as it is/.exec(w.message)?.[0]), ['include_custom_fonts', 'it is printed as it is']);
});

test('only saved html is rendered: tag arguments, raw text and send-time tokens stay as they are', () => {
  const r = createHublEnvironment().fromString(
    '{% set x = "X" %}{% module "a" path="@hubspot/rich_text" html="{{ personalization_token(\'deal.dealname\') }}" no_wrapper=True %}'
    + '|{% module "b" path="@hubspot/rich_text" html="{% raw %}{{ x }}{% endraw %}" no_wrapper=True %}', 'page.html').renderWithDetails({});
  assert.equal(unwrap(r.output), '<W:a_:rich_text>{{deal.dealname}}</span>|<W:b_:rich_text>{{ x }}</span>');
});

test('the {% rich_text %} tag renders HubL in its saved html too', () => {
  const page = { widgets: { body: { body: { html: '<p>{{ who }}</p>' } } } };
  const r = createHublEnvironment({ page }).fromString('{% set who = "us" %}{% rich_text "body" html="<p>template</p>" %}', 'page.html').renderWithDetails({});
  assert.equal(unwrap(r.output), '<W:body:rich_text><p>us</p></span>');
});

test('saved rich text that includes its own module is printed as it is there, with a warning', () => {
  const html = '<p>A</p>{% module "m" path="@hubspot/rich_text" no_wrapper=True %}';
  const r = createHublEnvironment({ page: { widgets: { m: { body: { html } } } } }).fromString('{% module "m" path="@hubspot/rich_text" no_wrapper=True %}', 'page.html').renderWithDetails({});
  assert.equal(unwrap(r.output), `<W:m_:rich_text><p>A</p><W:m_:rich_text>${html}</span></span>`);
  assert.equal(r.warnings.filter((w) => /includes the module it belongs to/.test(w.message)).length, 1);
});
