// SPDX-License-Identifier: GPL-3.0-or-later
//
// require_css / require_js, module.css / module.js and the include variables.
// The markup and order follow two HubSpot template previews (recorded while
// building this; not kept as oracle cases, because the includes also hold
// HubSpot's portal-specific meta tags and tracking scripts).

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHublEnvironment, MemoryLoader } from '../src/index.ts';
import { moduleJs } from '../src/hubl/assets.ts';

const files = {
  'theme/modules/a.module/module.html': '[{{ require_css("https://e.com/m.css") }}][{{ require_js("https://e.com/m.js") }}][{{ require_js("https://e.com/h.js", "head") }}]{{ module.t }}\n',
  'theme/modules/a.module/fields.json': '[{ "name": "t", "type": "text", "default": "dt" }]',
  'theme/modules/a.module/module.css': '.a { color: red; }\n',
  'theme/modules/a.module/module.js': 'console.log("a");\n',
};
const env = createHublEnvironment({ loader: new MemoryLoader(files) });
const out = (tpl: string) => env.fromString(tpl, 'theme/templates/page.html').render({});
const H = '{{ standard_header_includes }}';
const F = '{{ standard_footer_includes }}';

describe('require_css and require_js', () => {
  test('they print nothing where they are called', () => {
    assert.equal(out('[{{ require_css("https://e.com/t.css") }}][{{ require_js("https://e.com/a.js") }}][{% require_js %}<script></script>{% end_require_js %}]'), '[][][]');
  });
  test('the header lists CSS, then head scripts; each URL once, first options winning', () => {
    const page = out(`<h>${H}</h>{{ require_js("https://e.com/a.js", {"position": "head", "defer": true}) }}{{ require_css("https://e.com/t.css") }}{{ require_css("https://e.com/t.css") }}{% require_css %}<style>.x{}</style>{% end_require_css %}{{ require_css("https://e.com/q.css", {"async": true}) }}{% require_js position="head" %}<script>var h;</script>{% end_require_js %}`);
    assert.equal(page, '<h><link rel="stylesheet" href="https://e.com/t.css">\n<style>.x{}</style>\n'
      + '<link class="hs-async-css" rel="preload" href="https://e.com/q.css" as="style" onload="this.onload=null;this.rel=\'stylesheet\'">\n<noscript><link rel="stylesheet" href="https://e.com/q.css"></noscript>\n'
      + '<script defer src="https://e.com/a.js"></script>\n<script>var h;</script></h>');
  });
  test('{% require_head %} puts its body in the head, before the CSS, and prints nothing where it is', () => {
    const res = env.fromString(`<h>${H}</h><b>{{ require_css("https://e.com/t.css") }}{% require_head %}\n  <meta name="robots" content="noindex">\n{% end_require_head %}{% require_head %}\n  <meta name="robots" content="noindex">\n{% end_require_head %}</b>`, 'theme/templates/page.html').renderWithDetails({});
    assert.equal(res.output, '<h>\n  <meta name="robots" content="noindex">\n\n<link rel="stylesheet" href="https://e.com/t.css"></h><b></b>');
    assert.deepEqual(res.warnings, []);
  });
  test('{% require_head %} in a module reaches the head too', () => {
    const e = createHublEnvironment({ loader: new MemoryLoader({
      'theme/modules/m.module/module.html': '{% require_head %}<link rel="canonical" href="{{ module.u }}">{% end_require_head %}M',
      'theme/modules/m.module/fields.json': '[{ "name": "u", "type": "text", "default": "https://e.com/c" }]',
    }) });
    assert.equal(e.fromString(`<h>${H}</h>{% module "m" path="../modules/m" no_wrapper=True %}`, 'theme/templates/page.html').render({}),
      '<h><link rel="canonical" href="https://e.com/c"></h>M');
  });
  test('the footer gets scripts by default', () => {
    assert.equal(out(`{{ require_js("https://e.com/b.js", {"async": true}) }}{{ require_js("https://e.com/b.js") }}{% require_js %}<script>var y;</script>{% end_require_js %}<f>${F}</f>`),
      '<f><script async src="https://e.com/b.js"></script>\n<script>var y;</script></f>');
  });
  test('keyword arguments work as options', () => {
    assert.equal(out(`{{ require_js("https://e.com/a.js", position="head", defer=true) }}{{ require_css("https://e.com/q.css", async=true) }}<h>${H}</h><f>${F}</f>`),
      '<h><link class="hs-async-css" rel="preload" href="https://e.com/q.css" as="style" onload="this.onload=null;this.rel=\'stylesheet\'">\n<noscript><link rel="stylesheet" href="https://e.com/q.css"></noscript>\n<script defer src="https://e.com/a.js"></script></h><f></f>');
  });
  test('|replace and |upper on an include leave its assets alone', () => {
    assert.equal(out(`{{ require_js("https://e.com/a.js") }}{{ standard_footer_includes|replace("a", "b") }}|{{ standard_footer_includes|upper }}`),
      '<script src="https://e.com/a.js"></script>|<script src="https://e.com/a.js"></script>');
  });
  test('assets are filled in unescaped after |escapejs, |escapejson or |urlencode, as on HubSpot', () => {
    for (const f of ['|escapejs', '|escapejson', '|urlencode', '|urlencode|lower']) {
      const res = env.fromString(`{{ require_js("https://e.com/a.js") }}[{{ standard_footer_includes${f} }}]`, 'theme/templates/page.html').renderWithDetails({});
      assert.equal(res.output, '[<script src="https://e.com/a.js"></script>]', f);
      assert.equal(res.warnings.length, 0, f);
    }
  });
  test('an include that a filter cut up is dropped, with a warning', () => {
    for (const f of ['[0:2]', '[0:3]', '[0:2]|escapejs', '[1:]|urlencode', '|escapejs)[1:]', '|escapejs)[8:]', '|escapejs)[11:]', '|escapejs)[0:13]', '|urlencode)[0:20]', '|urlencode)[17:]']) {
      const expr = f.includes(')') ? `(standard_footer_includes${f}` : `standard_footer_includes${f}`;
      const res = env.fromString(`{{ require_js("https://e.com/a.js") }}[{{ ${expr} }}]`, 'theme/templates/page.html').renderWithDetails({});
      assert.equal(res.output, '[]', f);
      assert.match(res.warnings[0].message, /was cut up by a filter/, f);
    }
  });
  test('escape text that looks like a marker in the page itself is left alone', () => {
    const B = String.fromCharCode(92);
    for (const t of [`<script>var re=/[${B}uFDD0-${B}uFDEF]/;</script>`, `<script>var s="${B}uFDD0${B}uFDD2${B}uFDD3";</script>`, '<a href="?q=%EF%B7%90">x</a>',
      `<script>var s="${B}ufdd0${B}n";</script>`, `<p>C:${B}Users${B}ufo${B}x</p>`, `<p>C:${B}ufd${B}x</p>`, `${B}ufde-x`, '<a href="?q=%ef&r=1">', '?q=%EF%B7%90%',
      `<script>var s=/[${B}u00e0${B}ufdd0-${B}ufdef]/;</script>`, `"line2${B}uFDD0"`, `"type0${B}ufdd3${B}n"`, '?v=page1%EF%B7%90', '?v=data1%EF%B7%93']) {
      const res = env.fromString(t, 'theme/templates/page.html').renderWithDetails({});
      assert.equal(res.output, t);
      assert.equal(res.warnings.length, 0, t);
    }
  });
  test('a cut after escaping that leaves only part of the opening character can\'t be told from real text, and is left', () => {
    assert.equal(out('{{ require_js("https://e.com/a.js") }}[{{ (standard_footer_includes|urlencode)[0:6] }}]'), '[%EF%B7]');
  });
  test('filters applied twice still get the assets', () => {
    for (const f of ['|escapejs|urlencode', '|urlencode|urlencode', '|escapejs|upper']) {
      assert.equal(out(`{{ require_js("https://e.com/a.js") }}[{{ standard_footer_includes${f} }}]`), '[<script src="https://e.com/a.js"></script>]', f);
    }
  });
  test('private-use characters in a page are left alone', () => {
    const res = env.fromString('<i>\uE000\uE001\uE002\uE003</i>', 'theme/templates/page.html').renderWithDetails({});
    assert.equal(res.output, '<i>\uE000\uE001\uE002\uE003</i>');
    assert.equal(res.warnings.length, 0);
  });
  test('includes inside includes, macros and |render are filled in', () => {
    const e2 = createHublEnvironment({ loader: new MemoryLoader({ ...files, 'theme/templates/head.html': H }) });
    assert.equal(e2.fromString(`{% macro f() %}${F}{% endmacro %}{% include "./head.html" %}|{{ f() }}|{{ "{{ standard_header_includes }}"|render }}{{ require_css("https://e.com/t.css") }}`, 'theme/templates/page.html').render({}),
      '<link rel="stylesheet" href="https://e.com/t.css">||<link rel="stylesheet" href="https://e.com/t.css">');
  });
  test('position is read in any case', () => {
    assert.equal(out(`{{ require_js("https://e.com/1.js", "HEAD") }}{{ require_js("https://e.com/2.js", {"position": "Head"}) }}{% require_js position="HEAD" %}<script>var b;</script>{% end_require_js %}<h>${H}</h><f>${F}</f>`),
      '<h><script src="https://e.com/1.js"></script>\n<script src="https://e.com/2.js"></script>\n<script>var b;</script></h><f></f>');
  });
  test('a script block for the head and the same one for the footer are both kept', () => {
    assert.equal(out(`{% require_js position="head" %}<script>x</script>{% end_require_js %}{% require_js %}<script>x</script>{% end_require_js %}<h>${H}</h><f>${F}</f>`),
      '<h><script>x</script></h><f><script>x</script></f>');
  });
  test('the same block body twice is added once', () => {
    assert.equal(out(`{% require_css %}<style>.d{}</style>{% end_require_css %}{% require_css %}<style>.d{}</style>{% end_require_css %}{% require_js %}<script>var d;</script>{% end_require_js %}{% require_js %}<script>var d;</script>{% end_require_js %}<h>${H}</h><f>${F}</f>`),
      '<h><style>.d{}</style></h><f><script>var d;</script></f>');
  });
  test('with nothing required, the includes are empty', () => {
    assert.equal(out(`[${H}][${F}]`), '[][]');
  });
});

describe('module.css and module.js', () => {
  test('inlined once per module, before what module.html requires', () => {
    const page = out(`<h>${H}</h>{{ require_css("https://e.com/t.css") }}{% module "a1" path="../modules/a" %}{% module "a2" path="../modules/a" %}<f>${F}</f>`);
    const head = page.slice(0, page.indexOf('</h>'));
    assert.equal(head, '<h><link rel="stylesheet" href="https://e.com/t.css">\n<style>\n.a { color: red; }\n</style>\n<link rel="stylesheet" href="https://e.com/m.css">\n<script src="https://e.com/h.js"></script>');
    const foot = page.slice(page.indexOf('<f>'));
    assert.equal(foot, `<f>${moduleJs('console.log("a");\n', 'theme/modules/a.module')}\n<script src="https://e.com/m.js"></script></f>`);
  });
  test('the template\'s CSS comes before the modules\' CSS, wherever it is required (#109)', () => {
    const style = '<style>\n.a { color: red; }\n</style>';
    const t = '<link rel="stylesheet" href="https://e.com/t.css">';
    const blk = '<style>.t{}</style>';
    const m = '<link rel="stylesheet" href="https://e.com/m.css">';
    const tail = '\n<script src="https://e.com/h.js"></script>';
    const head = (page: string) => page.slice(0, page.indexOf('</h>'));
    // Required at the end of the body, after the modules (as in a published page's layout).
    assert.equal(head(out(`<h>${H}</h>{% module "a1" path="../modules/a" %}{{ require_css("https://e.com/t.css") }}{% require_css %}${blk}{% end_require_css %}<f>${F}</f>`)),
      `<h>${t}\n${blk}\n${style}\n${m}${tail}`);
    // Required in the head, before or after the include.
    for (const tpl of [`<h>{{ require_css("https://e.com/t.css") }}${H}</h>{% module "a1" path="../modules/a" %}`, `<h>${H}{{ require_css("https://e.com/t.css") }}</h>{% module "a1" path="../modules/a" %}`]) {
      assert.equal(head(out(tpl)), `<h>${t}\n${style}\n${m}${tail}`, tpl);
    }
  });
  test('a module\'s {% require_css %} block stays with its module, after the template\'s CSS', () => {
    const e = createHublEnvironment({ loader: new MemoryLoader({
      ...files,
      'theme/modules/b.module/module.html': '{% require_css %}<style>.b2{}</style>{% end_require_css %}B',
      'theme/modules/b.module/module.css': '.b {}\n',
    }) });
    const page = e.fromString(`<h>${H}</h>{% module "b" path="../modules/b" %}{% module "a1" path="../modules/a" %}{{ require_css("https://e.com/t.css") }}`, 'theme/templates/page.html').render({});
    assert.equal(page.slice(0, page.indexOf('</h>')), '<h><link rel="stylesheet" href="https://e.com/t.css">\n<style>\n.b {}\n</style>\n<style>.b2{}</style>\n'
      + '<style>\n.a { color: red; }\n</style>\n<link rel="stylesheet" href="https://e.com/m.css">\n<script src="https://e.com/h.js"></script>');
  });
  test('a stylesheet a module requires first and the template too goes with the template\'s CSS', () => {
    const page = out(`<h>${H}</h>{% module "a1" path="../modules/a" %}{{ require_css("https://e.com/t.css") }}{{ require_css("https://e.com/m.css", {"async": true}) }}`);
    assert.equal(page.slice(0, page.indexOf('</h>')), '<h><link rel="stylesheet" href="https://e.com/t.css">\n<link rel="stylesheet" href="https://e.com/m.css">\n'
      + '<style>\n.a { color: red; }\n</style>\n<script src="https://e.com/h.js"></script>');
  });
  test('a layout that requires its stylesheet after the child\'s modules still puts it first', () => {
    const e = createHublEnvironment({ loader: new MemoryLoader({
      ...files,
      'theme/css/main.css': '.x { color: red; }',
      'theme/templates/layouts/base.html': `<head>${H}</head><body>{% block body %}{% endblock %}{{ require_css(get_asset_url("../../css/main.css")) }}</body>`,
      'theme/templates/page.html': '{% extends "./layouts/base.html" %}{% block body %}{% module "a1" path="../modules/a" %}{% endblock %}',
    }) });
    const page = e.getTemplate('theme/templates/page.html').render({});
    assert.ok(page.startsWith('<head><link rel="stylesheet" href="/theme/css/main.css">\n<style>\n.a { color: red; }\n</style>'), page);
  });
  test('module.js is wrapped in a function, as on HubSpot', () => {
    assert.match(moduleJs('console.log("a");\n', 'x.module'), /^<script>\n {2}var module_\d+ = \(function\(\) \{\n {4}console\.log\("a"\);\n\n {2}\}\)\(\);\n<\/script>$/);
  });
});

describe('get_asset_url', () => {
  const fs = { ...files, 'theme/css/main.css': '.m{}', 'theme/modules/a.module/x.png': '' };
  const e = createHublEnvironment({ loader: new MemoryLoader(fs) });
  const r = (tpl: string) => e.fromString(tpl, 'theme/templates/page.html').renderWithDetails({});
  test('a file in the theme gives its path from the root', () => {
    assert.equal(r('{{ get_asset_url("../css/main.css") }}|{{ get_asset_url("/theme/css/main.css") }}|{{ get_asset_url("theme/css/main.css") }}').output, '/theme/css/main.css|/theme/css/main.css|/theme/css/main.css');
  });
  test('missing files, URLs and empty paths give "" with a warning (au_bare)', () => {
    const res = r('[{{ get_asset_url("css/main.css") }}][{{ get_asset_url("https://e.com/x.css") }}][{{ get_asset_url("") }}]');
    assert.equal(res.output, '[][][]');
    assert.equal(res.warnings.length, 3);
  });
  test('inside a module, paths are relative to the module', () => {
    const m = { ...fs, 'theme/modules/a.module/module.html': '{{ get_asset_url("./x.png") }}' };
    const me = createHublEnvironment({ loader: new MemoryLoader(m) });
    assert.equal(me.fromString('{% module "a" path="../modules/a" no_wrapper=True %}', 'theme/templates/page.html').render({}), '/theme/modules/a.module/x.png');
  });
});
