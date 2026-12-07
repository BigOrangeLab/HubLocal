// SPDX-License-Identifier: GPL-3.0-or-later
//
// File Manager images get HubSpot's resized src, srcset and sizes (#110). The
// expected markup follows published HubSpot pages.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHublEnvironment, MemoryLoader } from '../src/index.ts';
import type { SiteConfig } from '../src/hubl/site.ts';

const render = (tpl: string, site?: SiteConfig, context: Record<string, unknown> = {}) =>
  createHublEnvironment({ loader: new MemoryLoader({}), site }).fromString(tpl, 'theme/templates/page.html').render(context);

/** What a published page shows for a /hubfs/ file at the given size. */
function expected(host: string, path: string, w: number, h: number | null, before: string, after = '>'): string {
  const name = path.slice(path.lastIndexOf('/') + 1);
  const r = (n: number, k: number) => Math.floor(n * k + 0.5);
  const url = (k: number) => `https://${host}/hs-fs/hubfs/${path}?width=${r(w, k)}${h === null ? '' : `&amp;height=${r(h, k)}`}&amp;name=${name}`;
  const srcset = [0.5, 1, 1.5, 2, 2.5, 3].map((k) => `${url(k)} ${r(w, k)}w`).join(', ');
  return `<img src="${url(1)}"${before} srcset="${srcset}" sizes="(max-width: ${w}px) 100vw, ${w}px"${after}`;
}

describe('File Manager images', () => {
  test('an <img> with a width gets the resized src, srcset and sizes; heights round half up', () => {
    assert.equal(render('<img src="https://www.example.com/hubfs/app%20badge.png" alt="Badge" width="136" height="45" loading="lazy">'),
      expected('www.example.com', 'app%20badge.png', 136, 45, ' alt="Badge" width="136" height="45" loading="lazy"'));
    // Spelled out once: 45 × 0.5 = 22.5 gives 23, 45 × 2.5 = 112.5 gives 113.
    assert.match(render('<img src="https://www.example.com/hubfs/a.png" width="136" height="45">'),
      /\?width=68&amp;height=23&amp;name=a\.png 68w, .*\?width=340&amp;height=113&amp;name=a\.png 340w, .*\?width=408&amp;height=135&amp;name=a\.png 408w" sizes="\(max-width: 136px\) 100vw, 136px">$/);
  });
  test('without a height, the URLs have none; odd widths round half up', () => {
    assert.equal(render('<img src="https://files.example.com/hubfs/images/2024/hero.webp" class="hero" alt="" width="681" style="max-width: 100%; height: auto;">'),
      expected('files.example.com', 'images/2024/hero.webp', 681, null, ' class="hero" alt="" width="681" style="max-width: 100%; height: auto;"'));
    // Attributes before src stay where they are.
    assert.ok(render('<img class="hero" src="https://www.example.com/hubfs/a.png" width="10">').startsWith('<img class="hero" src="https://www.example.com/hs-fs/hubfs/a.png?width=10&amp;name=a.png" width="10" srcset='));
    assert.match(render('<img src="https://www.example.com/hubfs/a.png" width="681">'), / 341w, .* 1022w, .* 1703w, .* 2043w"/);
  });
  test('the URLs are on the site\'s domain, whichever domain the file was on', () => {
    assert.equal(render('<img src="https://files.example.com/hubfs/a.png" width="10" height="10">', { domain: 'www.example.com' }),
      expected('www.example.com', 'a.png', 10, 10, ' width="10" height="10"'));
  });
  test('rich text, templates and modules alike: the whole page is checked', () => {
    const rich = '<p>Text <img src="https://www.example.com/hubfs/inline.jpg" width="300" height="200" alt="Inline"></p>';
    assert.equal(render('<div>{{ body }}</div>', undefined, { body: rich }),
      `<div><p>Text ${expected('www.example.com', 'inline.jpg', 300, 200, ' width="300" height="200" alt="Inline"')}</p></div>`);
  });
  test('a self-closing tag keeps its ending; single-quoted and unquoted values work', () => {
    assert.equal(render("<img src='https://www.example.com/hubfs/a.png' width=20 />"),
      expected('www.example.com', 'a.png', 20, null, ' width=20', ' />'));
  });
  test('left as written: no width, SVG, a width that isn\'t whole pixels, a srcset already, other URLs', () => {
    const same = [
      '<img src="https://www.example.com/hubfs/a.png" alt="no width">',
      '<img src="https://www.example.com/hubfs/a.png" style="width: 450px">',
      '<img src="https://www.example.com/hubfs/logo.svg" width="106" height="44">',
      '<img src="https://www.example.com/hubfs/logo.SVG" width="106">',
      '<img src="https://www.example.com/hubfs/a.png" width="100%">',
      '<img src="https://www.example.com/hubfs/a.png" width="0">',
      '<img src="https://www.example.com/hubfs/a.png" width="10" height="auto">',
      '<img src="https://www.example.com/hubfs/a.png" width="10" srcset="a.png 1x">',
      '<img src="https://www.example.com/hubfs/a.png?v=2" width="10">',
      '<img src="/hubfs/a.png" width="10">',
      '<img src="https://cdn.example.com/images/a.png" width="10">',
      '<img src="https://example-1.fs1.hubspotusercontent-na1.net/hubfs/1/a.png" width="10">',
      '<img src="https://www.example.com:8080/hubfs/a.png" width="10">',
      '<script>var t = \'<img src="https://www.example.com/hubfs/a.png" width="10">\';</script>',
      '<!-- <img src="https://www.example.com/hubfs/a.png" width="10"> -->',
      '<img src="https://www.example.com/hubfs/a.png" width="10" height="">',
      '<img src="https://www.example.com/hubfs/my photo.png" width="10">',
      '<img src="https://www.example.com/hubfs/a&b.png" width="10">',
      '<script>x<img src="https://www.example.com/hubfs/a.png" width="10">',
      '<img src="https://www.example.com/hubfs/a.png" width="10"',
    ];
    for (const t of same) assert.equal(render(t), t, t);
  });
  test('attributes are read as a browser reads them', () => {
    // No space between attributes, an apostrophe in an unquoted value, stray quotes.
    assert.equal(render('<img src="https://www.example.com/hubfs/a.png"width="10">'),
      expected('www.example.com', 'a.png', 10, null, 'width="10"'));
    assert.equal(render('<img alt=Bob\'s src="https://www.example.com/hubfs/a.png" width="10">'),
      expected('www.example.com', 'a.png', 10, null, ' width="10"').replace('<img src=', '<img alt=Bob\'s src='));
    assert.equal(render('<img src="https://www.example.com/hubfs/a.png" alt="say "hi" there" width="10">'),
      expected('www.example.com', 'a.png', 10, null, ' alt="say "hi" there" width="10"'));
    // A ">" inside a quoted value doesn't end the tag.
    assert.equal(render('<img alt="a > b" src="https://www.example.com/hubfs/a.png" width="10"><img src="https://www.example.com/hubfs/b.png">'),
      expected('www.example.com', 'a.png', 10, null, ' width="10"').replace('<img src=', '<img alt="a > b" src=') + '<img src="https://www.example.com/hubfs/b.png">');
  });
  test('after a closed script, images are rewritten again', () => {
    assert.equal(render('<script>var a = "<img src=\'https://www.example.com/hubfs/a.png\' width=\'10\'>";</script><img src="https://www.example.com/hubfs/a.png" width="10">'),
      '<script>var a = "<img src=\'https://www.example.com/hubfs/a.png\' width=\'10\'>";</script>' + expected('www.example.com', 'a.png', 10, null, ' width="10"'));
  });
  test('a site domain only this machine serves keeps the file\'s domain', () => {
    for (const domain of ['localhost', 'localhost:3000', '127.0.0.1', 'dev.example.com:8080']) {
      assert.equal(render('<img src="https://www.example.com/hubfs/a.png" width="10">', { domain, scheme: 'http' }),
        expected('www.example.com', 'a.png', 10, null, ' width="10"'), domain);
    }
  });
  test('stylesheets and scripts rendered through HubL are left alone', () => {
    const e = createHublEnvironment({ loader: new MemoryLoader({ 'theme/js/main.js': 'var s = \'<img src="https://www.example.com/hubfs/a.png" width="10">\';' }) });
    assert.equal(e.getTemplate('theme/js/main.js').render({}), 'var s = \'<img src="https://www.example.com/hubfs/a.png" width="10">\';');
  });
  test('not in emails', () => {
    const t = '<img src="https://www.example.com/hubfs/a.png" width="10">';
    assert.equal(render(t, { pageType: 'email' }), t);
  });
});

// Review follow-ups (#112), and what a fuller comparison with published pages showed.
describe('File Manager images: follow-ups', () => {
  const site: SiteConfig = { domain: 'www.example.com', portalId: 123 };
  test('the portal\'s own file CDN is rewritten as /hubfs/ on the page\'s domain', () => {
    // Published pages: 239 such images reproduced exactly; SVGs and images without a width were left alone there too.
    const cdn = '<img src="https://123.fs1.hubspotusercontent-na1.net/hubfs/123/dir/Photo%201.webp" alt="P" width="704" height="752">';
    assert.equal(render(cdn, site), expected('www.example.com', 'dir/Photo%201.webp', 704, 752, ' alt="P" width="704" height="752"'));
    assert.equal(render('<img src="https://123.fs1.hubspotusercontent-na1.net/hubfs/123/icon.svg" width="40">', site), '<img src="https://123.fs1.hubspotusercontent-na1.net/hubfs/123/icon.svg" width="40">');
    // Another portal's files, or no domain to serve them from: left as they are.
    for (const s of [{ domain: 'www.example.com', portalId: 999 }, {}]) assert.equal(render(cdn, s), cdn);
    const other = '<img src="https://456.fs1.hubspotusercontent-na1.net/hubfs/456/a.png" width="10">';
    assert.equal(render(other, { domain: 'www.example.com' }), expected('www.example.com', 'a.png', 10, null, ' width="10"'));
    assert.equal(render('<img src="https://456.fs1.hubspotusercontent-na1.net/hubfs/789/a.png" width="10">', { domain: 'www.example.com' }), '<img src="https://456.fs1.hubspotusercontent-na1.net/hubfs/789/a.png" width="10">');
  });
  test('a fractional height is dropped, and the image resized by its width (seen once)', () => {
    assert.equal(render('<img src="https://www.example.com/hubfs/f.webp" alt="F" width="2000" height="1333.3333333333333" style="x">', site),
      expected('www.example.com', 'f.webp', 2000, null, ' alt="F" width="2000" style="x"'));
  });
  test('an <img> inside another tag\'s attribute is text, not a tag', () => {
    const t = '<div title="<img src=https://www.example.com/hubfs/a.png width=10>">x</div>';
    assert.equal(render(t, site), t);
  });
  test('parsing edge cases: a "/" in an unquoted value, <!-->, folders, case, non-HTML templates', () => {
    assert.match(render('<img src="https://www.example.com/hubfs/a.png" width="10" alt=a/>', site), / alt=a\/ srcset="[^"]*" sizes="[^"]*">$/);
    assert.match(render('<!--> <img src="https://www.example.com/hubfs/a.png" width="10"> <!-- c -->', site), /srcset=/);
    for (const t of ['<img src="https://www.example.com/hubfs/dir/" width="10">', '<img src="https://www.example.com/HUBFS/a.png" width="10">']) assert.equal(render(t, site), t);
    const json = '{"html": "<img src=\'https://www.example.com/hubfs/a.png\' width=\'10\'>"}';
    assert.equal(createHublEnvironment({ loader: new MemoryLoader({}), site }).fromString(json, 'theme/feed.json').render({}), json);
  });
});
