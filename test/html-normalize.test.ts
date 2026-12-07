// SPDX-License-Identifier: GPL-3.0-or-later
//
// A published HubSpot page is the rendered template written out again as
// jsoup does it (#107). Each rule here was measured on published pages.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHublEnvironment, MemoryLoader } from '../src/index.ts';
import { normalizeHtml as n } from '../src/hubl/html-normalize.ts';

describe('normalizeHtml', () => {
  test('tags: lower case (SVG too), no "/" on void elements, " />" on unknown self-closing ones, no space before ">"', () => {
    assert.equal(n('<DIV Class="a" ><BR/><img src="a.png" /><svg viewBox="0 0 1 1"><linearGradient id="g"/><path d="M0" /></svg></DIV>'),
      '<div class="a"><br><img src="a.png"><svg viewbox="0 0 1 1"><lineargradient id="g" /><path d="M0" /></svg></div>');
    // A "/" on an HTML element that isn't void is ignored.
    assert.equal(n('<div/>x</div>'), '<div>x</div>');
  });
  test('attributes: double quotes, the first of a repeated one, bare when written bare', () => {
    assert.equal(n("<a href='/x' title=y data-x data-x=\"2\" class=\"c\">t</a>"), '<a href="/x" title="y" data-x class="c">t</a>');
    // An empty value is bare only for a boolean attribute (or one valued with its own name).
    assert.equal(n('<script async="" src="a.js"></script><input required="required" value=""><a download="">d</a>'),
      '<script async src="a.js"></script><input required value=""><a download="">d</a>');
  });
  test('escaping: & < > in text, & and " in attributes, no-break spaces as &nbsp;, other characters as themselves', () => {
    assert.equal(n('<p title="a &amp; &quot;b&quot; <c>">AI & Autopilot <30 min &#39;q&#39; &rsquo; &copy; x &nbsp;</p>'),
      '<p title="a &amp; &quot;b&quot; <c>">AI &amp; Autopilot &lt;30 min \'q\' ’ ©&nbsp;x &nbsp;</p>');
    // An entity this file doesn't know is left as written, not escaped.
    assert.equal(n('<p>&zwj;&check;</p>'), '<p>&zwj;&check;</p>');
  });
  test('scripts, styles and comments are written as they are', () => {
    const raw = '<script>if (a < b && c > "d") {}</script><style>a > b { content: "&"; }</style><!-- <B>x</B> & -->';
    assert.equal(n(raw), raw);
  });
  test('the skeleton: <!doctype html>, no whitespace before <html> or <head>, whitespace after </body> moved inside', () => {
    assert.equal(n('\n<!DOCTYPE html>\n<html lang="en" >\n  <head>\n<title>T</title>\n  </head>\n  <body>\n<p>x</p>\n  </body>\n</html>\n'),
      '<!doctype html><html lang="en"><head>\n<title>T</title>\n  </head>\n  <body>\n<p>x</p>\n  \n\n</body></html>');
  });
  test('a fragment keeps its whitespace', () => {
    assert.equal(n('<p>a</p>\n<p>b</p>\n'), '<p>a</p>\n<p>b</p>\n');
  });
});

describe('normalizeHtml option', () => {
  test('off by default in the library (as a template preview); on with normalizeHtml', () => {
    const src = '<p class=a>x &amp; y<br/></p>';
    assert.equal(createHublEnvironment().fromString(src, 'page.html').render({}), src);
    assert.equal(createHublEnvironment({ normalizeHtml: true }).fromString(src, 'page.html').render({}), '<p class="a">x &amp; y<br></p>');
    // Not for emails, nor for templates that aren't HTML.
    assert.equal(createHublEnvironment({ normalizeHtml: true, site: { pageType: 'email' } }).fromString(src, 'page.html').render({}), src);
    assert.equal(createHublEnvironment({ normalizeHtml: true, loader: new MemoryLoader({ 'a.css': src }) }).getTemplate('a.css').render({}), src);
  });
  test('hublocal render normalizes; --raw-html prints the template\'s own markup', () => {
    const dir = mkdtempSync(join(tmpdir(), 'hublocal-norm-'));
    try {
      writeFileSync(join(dir, 'page.html'), '<p class=a>x<br/></p>');
      const cli = join(import.meta.dirname, '..', 'src', 'cli', 'index.ts');
      const run = (...a: string[]) => spawnSync(process.execPath, [cli, 'render', join(dir, 'page.html'), ...a], { encoding: 'utf8' }).stdout;
      assert.equal(run(), '<p class="a">x<br></p>');
      assert.equal(run('--raw-html'), '<p class=a>x<br/></p>');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
