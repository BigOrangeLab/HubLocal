// SPDX-License-Identifier: GPL-3.0-or-later
//
// The <style id="hs_editor_style"> block a published page gets from styles
// saved in the page editor. The shapes below were checked against 61
// published pages and the records they were built from; the names are made up.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHublEnvironment, MemoryLoader } from '../src/index.ts';
import { editorStyles } from '../src/hubl/editor-styles.ts';

const px = (value: number) => ({ units: 'px', value });
const cell = (name: string, children: unknown[][] = [], extra: Record<string, unknown> = {}) =>
  ({ name, type: 'cell', params: {}, rows: children.map((r) => Object.fromEntries(r.map((c, i) => [String(i * 4), c]))), rowMetaData: children.map(() => ({})), ...extra });
const mod = (name: string, extra: Record<string, unknown> = {}) => ({ name, type: 'custom_widget', params: { path: '../modules/m' }, rows: [], rowMetaData: [], ...extra });

test('nothing saved, nothing printed', () => {
  assert.equal(editorStyles(undefined), '');
  assert.equal(editorStyles({ main: cell('main', [[cell('cell_1', [[mod('widget_1')]])]]) }), '');
});

test('a module\'s old-style css is one line, with display: block first', () => {
  const area = cell('main', [[cell('cell_1', [[mod('widget_9', { params: { module_id: 1847337, css: { 'padding-bottom': '100px', 'padding-top': '100px' } } })]])]]);
  assert.equal(editorStyles({ main: area }),
    '\n#hs_cos_wrapper_widget_9  { display: block !important; padding-bottom: 100px !important; padding-top: 100px !important }\n');
});

test('sections, columns and modules: plain rules, then default, then mobile', () => {
  const area = {
    ...cell('main', [
      [cell('cell_1')],
      [cell('cell_2', [[mod('widget_3', { styles: { flexboxPositioning: 'TOP_CENTER', breakpointStyles: { mobile: { padding: { bottom: px(20) } } } } })]], {
        styles: { backgroundColor: { r: 239, g: 246, b: 255, a: 1 }, breakpointStyles: { default: { padding: { right: px(0), bottom: px(80), left: px(0) } } } },
      })],
    ]),
    rowMetaData: [
      { styles: { breakpointStyles: { default: { hidden: false, padding: { left: px(10), top: px(80) } }, mobile: { padding: { top: px(50) } } } } },
      { styles: { maxWidthSectionCentering: 1000, backgroundGradient: { colors: [{ color: { r: 255, g: 255, b: 255, a: 1 } }, { color: { r: 203, g: 224, b: 255, a: 0.5 } }], sideOrCorner: { verticalSide: 'BOTTOM' } } } },
    ],
  };
  assert.equal(editorStyles({ main: area }), `
.main-row-1-max-width-section-centering > .row-fluid {
  max-width: 1000px !important;
  margin-left: auto !important;
  margin-right: auto !important;
}
.widget_3-flexbox-positioning {
  display: -ms-flexbox !important;
  -ms-flex-direction: column !important;
  -ms-flex-align: center !important;
  -ms-flex-pack: start;
  display: flex !important;
  flex-direction: column !important;
  align-items: center !important;
  justify-content: flex-start;
}
.widget_3-flexbox-positioning > div {
  max-width: 100%;
  flex-shrink: 0 !important;
}
/* HubSpot Styles (default) */
.main-row-0-padding {
  padding-top: 80px !important;
  padding-left: 10px !important;
}
.main-row-0-hidden {
  display: block !important;
}
.main-row-1-background-layers {
  background-image: linear-gradient(to bottom, rgba(255, 255, 255, 1), rgba(203, 224, 255, 0.5)) !important;
  background-position: left top !important;
  background-size: auto !important;
  background-repeat: no-repeat !important;
}
.cell_2-padding {
  padding-bottom: 80px !important;
  padding-left: 0px !important;
  padding-right: 0px !important;
}
.cell_2-background-layers {
  background-image: linear-gradient(rgba(239, 246, 255, 1), rgba(239, 246, 255, 1)) !important;
  background-position: left top !important;
  background-size: auto !important;
  background-repeat: no-repeat !important;
}
/* HubSpot Styles (mobile) */
@media (max-width: 768px) {
  .main-row-0-padding {
    padding-top: 50px !important;
  }
  .widget_3-padding > #hs_cos_wrapper_widget_3 {
    padding-bottom: 20px !important;
  }
}
`);
});

test('columns and modules come in Java HashSet order of their names, after the sections', () => {
  // A published page listed module_17932884347303, module_17932884320343,
  // cell_17932884234412, widget_1793288423090 in this order, against the
  // order they appear in.
  const pad = { styles: { breakpointStyles: { mobile: { padding: { bottom: px(1) } } } } };
  const area = cell('main', [[
    cell('cell_17932884234412', [[mod('widget_1793288423090', pad)], [mod('module_17932884320343', pad)], [mod('module_17932884347303', pad)]], pad),
  ]]);
  const order = [...editorStyles({ main: area }).matchAll(/^ {2}\.(\w+)-padding/gm)].map((m) => m[1]);
  assert.deepEqual(order, ['module_17932884347303', 'module_17932884320343', 'cell_17932884234412', 'widget_1793288423090']);
});

test('a pulled page prints the block in standard_header_includes, after its CSS; a saved module with padding gets "-padding"', () => {
  const files = {
    'theme/modules/m.module/module.html': 'M',
    'theme/modules/m.module/fields.json': '[]',
    'theme/templates/page.html': '<head>{{ require_css("/a.css") }}{{ require_js("/h.js", "head") }}{{ standard_header_includes }}</head>'
      + '{% dnd_area "main" %}{% dnd_section %}{% dnd_module path="../modules/m" %}{% end_dnd_module %}{% end_dnd_section %}{% end_dnd_area %}',
  };
  const saved = cell('main', [[cell('cell_1', [[mod('widget_7', { styles: { breakpointStyles: { default: { padding: { top: px(5) } } } } })]])]]);
  const page = { id: '1', templatePath: 'theme/templates/page.html', layoutSections: { main: saved } };
  const out = createHublEnvironment({ loader: new MemoryLoader(files), page }).getTemplate('theme/templates/page.html').render({});
  const head = out.slice(0, out.indexOf('</head>'));
  assert.match(head, /<link rel="stylesheet" href="\/a.css">\n<!-- Editor Styles -->\n<style id="hs_editor_style" type="text\/css">\n\/\* HubSpot Styles \(default\) \*\/\n\.widget_7-padding > #hs_cos_wrapper_widget_7 \{\n {2}padding-top: 5px !important;\n\}\n<\/style>\n<script src="\/h.js"><\/script>/);
  assert.match(out, /class="span12 widget-span widget-type-custom_widget [^"]*widget_7-padding[^"]*"/);
  // Without a page, nothing changes.
  const plain = createHublEnvironment({ loader: new MemoryLoader(files) }).getTemplate('theme/templates/page.html').render({});
  assert.doesNotMatch(plain, /hs_editor_style|-padding/);
});

test('review follow-ups: module types, bare gradient colors, warnings, escaping', () => {
  const warnings: string[] = [];
  const area = {
    ...cell('main', [[cell('cell_1', [[
      // Any node that isn't a "cell" is a module, as dnd.ts treats it.
      { name: 'widget_5', type: 'module', params: { css: { color: 'red</style><script>x()</script>' } }, rows: [], rowMetaData: [], styles: { breakpointStyles: { default: { padding: { top: px(10) } } } } },
    ]], { styles: { backgroundImage: { imageUrl: 'https://example.com/i.png' }, breakpointStyles: { tablet: { padding: { top: px(1) } } } } })]]),
    rowMetaData: [{ styles: { backgroundGradient: { colors: [{ r: 255, g: 0, b: 0, a: 1 }, { r: 0, g: 0, b: 255, a: 1 }] } } }],
  };
  const css = editorStyles({ main: area }, (m) => warnings.push(m));
  assert.match(css, /#hs_cos_wrapper_widget_5 {2}\{ display: block !important; color: red\\3c \/style>\\3c script>x\(\)\\3c \/script> !important \}/);
  assert.doesNotMatch(css, /<\//);
  assert.match(css, /\.widget_5-padding > #hs_cos_wrapper_widget_5 \{/);
  assert.match(css, /linear-gradient\(rgba\(255, 0, 0, 1\), rgba\(0, 0, 255, 1\)\)/);
  assert.equal(warnings.length, 3);
  assert.match(warnings.join('\n'), /cell_1 has a background image/);
  assert.match(warnings.join('\n'), /"tablet" breakpoint aren't printed/);
  assert.match(warnings.join('\n'), /contains "<"/);
});

test('a saved module with a margin gets "-margin" for its CSS (assumed, as for padding)', () => {
  const files = {
    'theme/modules/m.module/module.html': 'M', 'theme/modules/m.module/fields.json': '[]',
    'theme/templates/page.html': '{{ standard_header_includes }}{% dnd_area "main" %}{% dnd_section %}{% dnd_module path="../modules/m" %}{% end_dnd_module %}{% end_dnd_section %}{% end_dnd_area %}',
  };
  const saved = cell('main', [[cell('cell_1', [[mod('widget_8', { styles: { breakpointStyles: { default: { margin: { top: px(5) } } } } })]])]]);
  const out = createHublEnvironment({ loader: new MemoryLoader(files), page: { id: '1', layoutSections: { main: saved } } }).getTemplate('theme/templates/page.html').render({});
  assert.match(out, /\.widget_8-margin > #hs_cos_wrapper_widget_8 \{\n {2}margin-top: 5px !important;/);
  assert.match(out, /class="[^"]*widget_8-margin[^"]*"/);
});
