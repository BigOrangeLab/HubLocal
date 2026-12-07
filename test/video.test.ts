// SPDX-License-Identifier: GPL-3.0-or-later
//
// {% video_player %}. The markup is pinned by the video_player_* HubSpot
// cases; these check what they can't: the portal id, the hublet's host, the
// footer loader and the warnings.

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { createHublEnvironment, MemoryLoader } from '../src/index.ts';
import { checkSiteConfig } from '../src/hubl/site.ts';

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
  test('the portal id comes from the site config, not a template variable', () => {
    assert.equal(src(render('{% set portal_id = "abc" %}{% video_player "v" player_id="1" %}', { portalId: 77 }).output), 'https://play.hubspotvideo.com/v/77/id/1');
  });
  test('hublet is a site setting; a value that isn\'t text is ignored by the API', () => {
    assert.doesNotThrow(() => checkSiteConfig({ portalId: 1, hublet: 'na2' }));
    assert.throws(() => checkSiteConfig({ hublet: 2 }), /"hublet" should be text/);
    assert.equal(src(render('{% video_player "v" player_id="1" %}', { portalId: 1, hublet: 2 }).output), 'https://play.hubspotvideo.com/v/1/id/1');
  });
  test('a widget_block, with widget_attribute values (video_player_widget_block)', () => {
    const out = render('{% widget_block video_player "wb" player_id="5" %}{% widget_attribute "autoplay" %}true{% end_widget_attribute %}{% widget_attribute "loop" %}false{% end_widget_attribute %}{% end_widget_block %}', { portalId: 1 }).output;
    assert.equal(src(out), 'https://play.hubspotvideo.com/v/1/id/5?autoplay=true');
    assert.match(out, /data-hsv-autoplay="true" data-hsv-loop="false"/);
  });
  test('values saved in the page editor win over the tag', () => {
    const page = { widgets: { embed_player: { body: { player_id: 987654, autoplay: true }, id: 'embed_player', name: 'embed_player', type: 'module' } } };
    const env = createHublEnvironment({ loader: new MemoryLoader({ 't.html': '{% video_player "embed_player" player_id="1" %}' }), site: { portalId: 1 }, page });
    assert.equal(src(env.getTemplate('t.html').render({})), 'https://play.hubspotvideo.com/v/1/id/987654?autoplay=true');
  });
  test('a conversion_asset with whitespace gives an empty ca (video_player_ca_space)', () => {
    assert.equal(src(render(`{% video_player "v" player_id="1" conversion_asset='{"type":"CTA","id":"a b"}' %}`, { portalId: 1 }).output), 'https://play.hubspotvideo.com/v/1/id/1?ca=');
  });
  test('review follow-ups: null saved values, the attribute warning, portal and hublet checks', () => {
    const page = { widgets: { v: { body: { player_id: 9, width: null, autoplay: null }, id: 'v', name: 'v', type: 'module' } } };
    const env = createHublEnvironment({ loader: new MemoryLoader({ 't.html': '{% video_player "v" player_id="1" width="640" %}' }), site: { portalId: 1 }, page });
    const out = env.getTemplate('t.html').render({});
    assert.equal(src(out), 'https://play.hubspotvideo.com/v/1/id/9');
    assert.match(out, /max-width: 640px;/);
    assert.doesNotMatch(out, /null|data-hsv-autoplay/);
    const wb = render('{% widget_block video_player "wb" player_id="5" autoplay=false %}{% widget_attribute "autoplay" %}true{% end_widget_attribute %}{% end_widget_block %}', { portalId: 1 });
    assert.match(wb.warnings[0].message, /the tag sets autoplay, so HubSpot ignores/);
    assert.match(render('{% video_player "v" player_id="1" %}', { portalId: '' }).warnings[0].message, /set portalId/);
    assert.match(render(`{% video_player "v" player_id="1" conversion_asset='{"id":"a b"}' %}`, { portalId: 1 }).warnings[0].message, /empties the conversion asset/);
    assert.throws(() => checkSiteConfig({ hublet: 'na2.example' }), /data center/);
    assert.equal(src(render('{% video_player "v" player_id="1" %}', { portalId: 1, hublet: 'eu-1' }).output), 'https://play.hubspotvideo.com/v/1/id/1');
  });
});
