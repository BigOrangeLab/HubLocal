// SPDX-License-Identifier: GPL-3.0-or-later
//
// {% video_player %}. The markup is pinned by the video_player_* HubSpot
// cases; these check what they can't: the portal id, the hublet's host, the
// footer loader and the warnings.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHublEnvironment, MemoryLoader } from '../src/index.ts';

const make = (site = {}) => createHublEnvironment({ loader: new MemoryLoader({}), site });
const render = (tpl: string, site = {}) => make(site).fromString(tpl, 'theme/templates/page.html').renderWithDetails({ content: { id: 42 } });
const src = (html: string) => /data-hsv-src="([^"]*)"/.exec(html)?.[1];

describe('video_player', () => {
  test('the player URL has the portal id, on the hublet\'s host', () => {
    const tag = '{% video_player "v" player_id="123" autoplay="true" muted="true" %}';
    assert.equal(src(render(tag, { portalId: 77 }).output), 'https://play.hubspotvideo.com/v/77/id/123?autoplay=true&amp;muted=true');
    assert.equal(src(render(tag, { portalId: 77, hublet: 'na2' }).output), 'https://play-na2.hubspotvideo.com/v/77/id/123?autoplay=true&amp;muted=true');
  });
  test('no portal id: it still renders, with a warning', () => {
    const res = render('{% video_player "v" player_id="123" %}');
    assert.equal(src(res.output), 'https://play.hubspotvideo.com/v/0/id/123');
    assert.match(res.warnings[0].message, /set portalId in the site config/);
  });
  test('no numeric player_id: nothing, with a warning', () => {
    for (const args of ['', 'player_id="abc"', 'autoplay=true player_id=123']) {
      const res = render(`[{% video_player "v" ${args} %}]`, { portalId: 1 });
      assert.equal(res.output, '[]', args);
      assert.match(res.warnings.at(-1)!.message, /HubSpot renders nothing/, args);
    }
  });
  test('the footer gets HubSpot\'s loader once, with the portal and page ids', () => {
    const page = render('{% video_player "a" player_id="1" %}{% video_player "b" player_id="2" %}<f>{{ standard_footer_includes }}</f>', { portalId: 77 }).output;
    const foot = page.slice(page.indexOf('<f>'));
    assert.equal(foot.split('video-embed/ex/loader.js').length, 2);
    assert.match(foot, /<!-- HubSpot Video embed loader -->\n<script async data-hs-portal-id="77" data-hs-ignore="true" data-cookieconsent="ignore" data-hs-page-id="42" src="https:\/\/static\.hsappstatic\.net\/video-embed\/ex\/loader\.js"><\/script>/);
  });
  test('embed ids are UUID-shaped, differ per embed and stay the same from render to render', () => {
    const ids = (s: string) => [...s.matchAll(/data-hsv-embed-id="([^"]*)"/g)].map((m) => m[1]);
    const tpl = '{% video_player "a" player_id="1" %}{% video_player "b" player_id="1" %}';
    const first = ids(render(tpl, { portalId: 1 }).output);
    assert.equal(first.length, 2);
    assert.notEqual(first[0], first[1]);
    for (const id of first) assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.deepEqual(ids(render(tpl, { portalId: 1 }).output), first);
  });
  test('attribute values are escaped', () => {
    const out = render(`{% video_player "v" player_id="1" width='6<x"' %}`, { portalId: 1 }).output;
    assert.match(out, /data-hsv-width="6&lt;x&quot;"/);
    assert.match(out, /max-width: 6&lt;x&quot;; margin/);
  });
});
