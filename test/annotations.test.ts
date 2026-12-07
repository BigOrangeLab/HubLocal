// SPDX-License-Identifier: GPL-3.0-or-later
//
// Template annotations (`<!-- templateType: ... -->`) are left out of the
// page, with the whitespace after them, as on a page served by HubSpot: an
// extended base layout and an included partial both lost theirs there.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHublEnvironment, Environment, MemoryLoader } from '../src/index.ts';

const files = {
  'theme/templates/layouts/base.html': '<!--\n  templateType: none\n-->\n<!doctype html>\n<body>{% block body %}{% endblock %}</body>',
  'theme/templates/page.html': '<!--\n  templateType: page\n  label: Page\n-->\n{% extends "./layouts/base.html" %}{% block body %}\n{% include "./partials/card.html" %}{% endblock %}',
  'theme/templates/partials/card.html': '<!--\n  templateType: page\n  isAvailableForNewContent: false\n  label: Card (partial)\n-->\n{# note #}\n<main>card</main>',
  'theme/templates/standalone.html': '<!--\n  templateType: page\n  label: Standalone\n-->\n\n<p>hi</p>',
  'theme/templates/note.html': '<!-- just a note -->\n<p>n</p>',
  'theme/templates/later.html': '<p>a</p>\n<!-- templateType: page -->\n<p>b</p>',
  'theme/templates/inc-note.html': '[{% include "./note.html" %}]',
  'theme/templates/hubl-annotation.html': '<!-- templateType: {{ "page" }} -->x',
  'theme/templates/macros.html': '<!--\n  templateType: none\n-->\n{% macro m() %}M{% endmacro %}',
  'theme/templates/imports.html': '{% import "./macros.html" as lib %}[{{ lib.m() }}]',
};
const env = createHublEnvironment({ loader: new MemoryLoader(files) });
const render = (name: string) => env.getTemplate(name).renderWithDetails({}).output;

describe('template annotations', () => {
  test('an extended layout and an included partial drop their annotation and the whitespace after it', () => {
    assert.equal(render('theme/templates/page.html'), '<!doctype html>\n<body>\n\n<main>card</main></body>');
  });

  test("the page template's own annotation is dropped", () => {
    assert.equal(render('theme/templates/standalone.html'), '<p>hi</p>');
  });

  test('a leading comment without templateType stays, in the page and in an include', () => {
    assert.equal(render('theme/templates/note.html'), '<!-- just a note -->\n<p>n</p>');
    assert.equal(render('theme/templates/inc-note.html'), '[<!-- just a note -->\n<p>n</p>]');
  });

  test('only the comment at the very top counts', () => {
    assert.equal(render('theme/templates/later.html'), '<p>a</p>\n<!-- templateType: page -->\n<p>b</p>');
  });

  test('an annotation with HubL in it is not recognised', () => {
    assert.equal(render('theme/templates/hubl-annotation.html'), '<!-- templateType: page -->x');
  });

  test('imported templates still provide their macros', () => {
    assert.equal(render('theme/templates/imports.html'), '[M]');
  });

  test('templates from a string are treated the same way', () => {
    assert.equal(env.renderString('<!-- templateType: page -->\nx'), 'x');
  });

  test('a plain Environment (not HubL) keeps the comment', () => {
    const plain = new Environment({ loader: new MemoryLoader(files) });
    assert.equal(plain.getTemplate('theme/templates/standalone.html').render({}), files['theme/templates/standalone.html']);
  });
});

// A portal printed included files without the whitespace at their end
// (include_trailing_whitespace): "x\n\n" as "x", "y  \n" as "y".
test('a template loses the whitespace at the end of its file, not inside a tag', () => {
  const env = createHublEnvironment({ loader: new MemoryLoader({
    'theme/a.html': 'x\n\n', 'theme/b.html': 'y  \n', 'theme/c.html': '{% if true %}z \n{% endif %}\n',
    'theme/page.html': '[{% include "./a.html" %}][{% include "./b.html" %}][{% include "./c.html" %}]',
  }) });
  assert.equal(env.getTemplate('theme/page.html').render({}), '[x][y][z \n]');
});

test('strings rendered as HubL keep their trailing whitespace', () => {
  const env = createHublEnvironment();
  assert.equal(env.renderString('[{{ "a {{ 1 }} "|render }}]'), '[a 1 ]');
  assert.equal(env.renderString("{% set s = 'a {{ 1 }}  ' %}[{{ s }}]"), '[a 1  ]');
});
