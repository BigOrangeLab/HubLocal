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

describe('normalizeHtml: review follow-ups', () => {
  test('<?xml ?> and other <! > markup become comments; a doctype with ids is kept; one after an element is dropped', () => {
    assert.equal(n('<div><?xml version="1.0"?><!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "x.dtd"><svg></svg></div>'),
      '<div><!--?xml version="1.0"?--><svg></svg></div>');
    assert.equal(n('<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0//EN" "x.dtd">\n<html><body>x</body></html>'),
      '<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0//EN" "x.dtd"><html><body>x</body></html>');
    assert.equal(n('<p>Before</p>Hello <!DOCTYPE html><p>x</p>'), '<p>Before</p>Hello <p>x</p>');
  });
  test('a tag that never ends leaves the rest of the page as written, with a warning', () => {
    const warnings: string[] = [];
    assert.equal(n('<p>ok &amp; fine</p><a title="it\'s>broken</a><p>rest & more</p>', (m) => warnings.push(m)),
      '<p>ok &amp; fine</p><a title="it\'s>broken</a><p>rest & more</p>');
    assert.match(warnings[0], /never ends/);
  });
  test('textarea and title hold text, not markup', () => {
    assert.equal(n('<textarea><div class=x>hi</div> &amp;</textarea><title>A <B>c & d</title>'),
      '<textarea>&lt;div class=x&gt;hi&lt;/div&gt; &amp;</textarea><title>A &lt;B&gt;c &amp; d</title>');
  });
  test('after </body>: content goes into the body in order; a document without </body> is closed', () => {
    assert.equal(n('<html><body><p>x</p></body>\n<script>1</script>\n</html>\n'), '<html><body><p>x</p>\n<script>1</script>\n\n</body></html>');
    assert.equal(n('<html><body><p>x</p>'), '<html><body><p>x</p></body></html>');
  });
  test('a fragment keeps leading whitespace before a comment; a no-break space isn\'t whitespace', () => {
    assert.equal(n('\n<!-- c -->\n<p>a</p>'), '\n<!-- c -->\n<p>a</p>');
    assert.equal(n('<html>\u00a0<head></head><body></body></html>'), '<html>&nbsp;<head></head><body></body></html>');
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
