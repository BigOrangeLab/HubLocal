// SPDX-License-Identifier: GPL-3.0-or-later
//
// {% global_partial %}: the wrapper and whitespace follow a page rendered by
// HubSpot (see the PR that added it); no hubspot-cases.json case covers it yet.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHublEnvironment, MemoryLoader } from '../src/index.ts';

const files = {
  'theme/templates/partials/header.html': '<!--\n  templateType: global_partial\n  label: Header\n-->\n<header>{{ title }}</header>\n',
  'theme/templates/partials/comment-first.html': '<!--\n  templateType: global_partial\n-->\n\n{# a note #}\n<a href="#main">Skip</a>\n',
  'theme/templates/partials/unmarked.html': '<footer>F</footer>',
  'theme/templates/partials/sets.html': '<!-- templateType: global_partial -->{% set inner = "I" %}[{{ outer }}]',
  'theme/templates/partials/self.html': '<!-- templateType: global_partial -->x{% global_partial path="./self.html" %}',
  'theme/templates/partials/a&b.html': '<!-- templateType: global_partial -->amp',
};
const env = createHublEnvironment({ loader: new MemoryLoader(files) });
const r = (tpl: string, ctx: Record<string, unknown> = {}) => env.fromString(tpl, 'theme/templates/layouts/base.html').renderWithDetails(ctx);

describe('global_partial', () => {
  test('renders the partial in a div naming its path, without the annotation or trailing whitespace', () => {
    const res = r('{% global_partial path="../partials/header.html" %}', { title: 'Hi' });
    assert.equal(res.output, '<div data-global-resource-path="theme/templates/partials/header.html"><header>Hi</header></div>');
    assert.deepEqual(res.warnings, []);
  });

  test('only the whitespace right after the annotation goes, as on HubSpot', () => {
    const res = r("{% global_partial path='../partials/comment-first.html' %}");
    assert.equal(res.output, '<div data-global-resource-path="theme/templates/partials/comment-first.html">\n<a href="#main">Skip</a></div>');
  });

  test('paths resolve like include: bare paths start at the root', () => {
    assert.equal(r('{% global_partial path="/theme/templates/partials/header.html" %}').output, r('{% global_partial path="../partials/header.html" %}').output);
    assert.equal(r('{% global_partial path="theme/templates/partials/header.html" %}').output, r('{% global_partial path="../partials/header.html" %}').output);
  });

  test('the path can be a variable', () => {
    assert.match(r('{% global_partial path=p %}', { p: '../partials/header.html' }).output, /^<div data-global-resource-path=/);
  });

  test('sees the template variables, but its sets stay inside it', () => {
    const res = r('{% set outer = "O" %}{% global_partial path="../partials/sets.html" %}|{{ inner }}');
    assert.equal(res.output, '<div data-global-resource-path="theme/templates/partials/sets.html">[O]</div>|');
  });

  test('a partial without the annotation still renders, with a warning', () => {
    const res = r('{% global_partial path="../partials/unmarked.html" %}');
    assert.equal(res.output, '<div data-global-resource-path="theme/templates/partials/unmarked.html"><footer>F</footer></div>');
    assert.match(res.warnings[0].message, /templateType: global_partial/);
  });

  test('a missing partial renders nothing, with a warning', () => {
    const res = r('a{% global_partial path="../partials/nope.html" %}b');
    assert.equal(res.output, 'ab');
    assert.match(res.warnings[0].message, /not found.*theme\/templates\/partials\/nope\.html/);
  });

  test('no path renders nothing, with a warning', () => {
    const res = r('a{% global_partial %}b');
    assert.equal(res.output, 'ab');
    assert.match(res.warnings[0].message, /needs a path/);
  });

  test('the path in the attribute is escaped', () => {
    assert.equal(r('{% global_partial path="../partials/a&b.html" %}').output, '<div data-global-resource-path="theme/templates/partials/a&amp;b.html">amp</div>');
  });

  test('a partial that places itself stops at the depth limit', () => {
    const res = r('{% global_partial path="../partials/self.html" %}');
    assert.ok(res.warnings.some((w) => /depth/i.test(w.message)));
  });
});
