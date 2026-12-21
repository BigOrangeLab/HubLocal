// SPDX-License-Identifier: GPL-3.0-or-later
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHublEnvironment, MemoryLoader, SqliteBlog, importBlogJson } from '../src/index.ts';
import { checkSiteConfig } from '../src/hubl/site.ts';
import type { BlogPageConfig } from '../src/index.ts';

const snapshot = JSON.parse(readFileSync(new URL('../examples/blog/data/blog.json', import.meta.url), 'utf8'));
const store = new SqliteBlog();
importBlogJson(store, snapshot);

function render(src: string, blogPage?: BlogPageConfig, extra: Record<string, unknown> = {}) {
  const env = createHublEnvironment({ loader: new MemoryLoader({ 't.html': src }), providers: { blog: store }, site: { domain: 'www.example.com', ...(blogPage ? { blogPage } : {}), ...extra } });
  return env.getTemplate('t.html').renderWithDetails({});
}
const out = (src: string, page?: BlogPageConfig) => render(src, page).output;
const warnings = (src: string, page?: BlogPageConfig) => render(src, page).warnings.map((w) => w.message);

describe('blog store and import', () => {
  test('the example listing template names the tag on a tag listing, without warnings', () => {
    const tpl = readFileSync(new URL('../examples/blog/templates/blog-listing.html', import.meta.url), 'utf8');
    for (const path of ['tag/engines', 'tag/ENGINES']) {
      const res = render(tpl, { blog: 'default', path });
      assert.match(res.output, /<h1>Field Notes: Engines<\/h1>/);
      assert.deepEqual(res.warnings, []);
    }
  });
  test('importBlogJson counts each kind, and accepts API responses', () => {
    const s = new SqliteBlog();
    assert.deepEqual(importBlogJson(s, { tags: { results: [{ id: 1, name: 'A', slug: 'a' }] } }), { blogs: 0, posts: 0, authors: 0, tags: 1 });
    assert.equal(s.get('tag', '1')?.data.name, 'A');
  });
  test('replace clears a kind first; objects need ids', () => {
    const s = new SqliteBlog();
    importBlogJson(s, { tags: [{ id: 1 }, { id: 2 }] });
    importBlogJson(s, { tags: [{ id: 3 }] }, { replace: true });
    assert.deepEqual(s.list('tag').map((t) => t.id), ['3']);
    assert.throws(() => importBlogJson(s, { posts: [{ name: 'x' }] }), /has no "id"/);
    assert.throws(() => importBlogJson(s, { nope: [] }), /needs "blogs"/);
  });
});

describe('blog functions', () => {
  test('blog_recent_posts: published posts, newest first, limited', () => {
    assert.equal(out('{% for p in blog_recent_posts("default", 5) %}{{ p.name }};{% endfor %}'), 'Notes on Note G;A-0 and After;The Analytical Engine;');
    assert.equal(out('{{ blog_recent_posts(100, 1)|map(attribute="id")|join }}'), '402');
  });
  test('post fields', () => {
    const t = '{% set p = blog_post_by_id(400) %}{{ p.absolute_url }}|{{ p.post_summary }}|{{ p.blog_post_author.display_name }}|{{ p.topic_list|map(attribute="slug")|join(",") }}|{{ p.parent_blog.name }}|{{ p.use_featured_image }}|{{ p.publish_date|datetimeformat("%Y-%m-%d") }}';
    assert.equal(out(t), 'https://www.example.com/notes/analytical-engine|<p>It weaves algebraic patterns.</p>|Ada Lovelace|engines|Field Notes|true|2026-09-01');
    assert.equal(out('{{ blog_post_by_id(401.0).post_list_content }}'), '<p>Why compilers.</p>');
  });
  test('tag and author posts, popular posts', () => {
    assert.equal(out('{{ blog_recent_tag_posts("default", "compilers", 5)|map(attribute="id")|join(",") }}'), '402,401');
    assert.equal(out('{{ blog_recent_tag_posts("default", ["engines", "compilers"], 5)|length }}'), '3');
    assert.equal(out('{{ blog_recent_author_posts("default", "ada-lovelace", 5)|map(attribute="id")|join(",") }}'), '402,400');
    assert.equal(out('{{ blog_popular_posts("default", 3)|map(attribute="id")|join(",") }}'), '401,400,402');
    assert.match(warnings('{{ blog_popular_posts("default", 3, none, "30") }}')[0], /time frame "30" is ignored/);
  });
  test('tag posts with AND, and the old names', () => {
    assert.equal(out('{{ blog_recent_tag_posts("default", ["engines", "compilers"], 5, "AND")|map(attribute="id")|join(",") }}'), '402');
    assert.equal(out('{{ blog_recent_tag_posts("default", "engines,compilers", 5, logical_operator="and")|length }}'), '1');
    assert.match(warnings('{{ blog_recent_tag_posts("default", "engines", 5, "XOR") }}')[0], /"AND" or "OR"/);
    assert.equal(out('{{ blog_recent_topic_posts("default", "engines", 5)|length }}|{{ blog_topics("default")|length }}'), '2|2');
  });
  test('blog_by_id gives the blog; ids may be Doubles; a negative limit gives nothing', () => {
    assert.equal(out('{{ blog_by_id(100).name }}|{{ blog_total_post_count(100.0) }}'), 'Field Notes|3');
    assert.equal(out('{{ blog_recent_posts("default", -1)|length }}'), '0');
    assert.match(warnings('{{ blog_recent_posts("default", -1) }}')[0], /negative/);
  });
  test('tags (most used first, only used ones), authors, count', () => {
    assert.equal(out('{{ blog_tags("default")|map(attribute="slug")|join(",") }}'), 'compilers,engines');
    assert.equal(out('{{ blog_authors("default")|map(attribute="display_name")|join(",") }}'), 'Ada Lovelace,Grace Hopper');
    assert.equal(out('{{ blog_total_post_count() }}'), '3');
  });
  test('URLs', () => {
    assert.equal(out('{{ blog_all_posts_url("default") }} {{ blog_tag_url("default", "engines") }} {{ blog_author_url(100, "ada-lovelace") }}'),
      'https://www.example.com/notes/all https://www.example.com/notes/tag/engines https://www.example.com/notes/author/ada-lovelace');
    assert.equal(out('{{ blog_post_archive_url("default", 2026, 9) }} {{ blog_post_archive_url("default", 2026) }}'), 'https://www.example.com/notes/archive/2026/09 https://www.example.com/notes/archive/2026');
    // Outside a blog page, blog_page_link is only the path (checked on a portal).
    assert.equal(out('{{ blog_page_link(1) }} {{ blog_page_link(3) }}'), '/page/1 /page/3');
    // A tag or author URL needs a slug that exists (any case); a name gives ''.
    assert.equal(out('[{{ blog_tag_url("default", "ENGINES") }}][{{ blog_tag_url("default", "Engines Two") }}][{{ blog_author_url("default", "nope") }}]'),
      '[https://www.example.com/notes/tag/engines][][]');
  });
  test('posts, authors, tags and blogs print as HubSpot\'s objects do', () => {
    const env = createHublEnvironment({ loader: new MemoryLoader({ 't.html': '{% set p = blog_recent_posts("default", 1)[0] %}[{{ p }}][{{ p.blog_author }}][{{ p.tag_list }}][{{ p.parent_blog }}]' }), providers: { blog: store }, site: { domain: 'www.example.com', portalId: 123 } });
    assert.equal(env.getTemplate('t.html').render({}), '[BlogPost 402 Notes on Note G][Ada Lovelace][[Engines, Compilers]][\'Field Notes\' blog (100) of hub id 123]');
  });
  test('post fields checked on a portal', () => {
    const t = '{% set p = blog_recent_posts("default", 1)[0] %}[{{ p.url == p.absolute_url }}][{{ p.label }}][{{ p.author_name }}][{{ p.blog_author.url }}][{{ p.blog_author.name }}][{{ p.tag_list[0].label }}][{{ type(p.publish_date_local_time) }}][{{ p.publish_date_localized }}]';
    const env = createHublEnvironment({ loader: new MemoryLoader({ 't.html': t }), providers: { blog: store }, timeZone: 'America/New_York', site: { domain: 'www.example.com' } });
    assert.match(env.getTemplate('t.html').render({}), /^\[true\]\[Notes on Note G\]\[\]\[\]\[Ada Lovelace\]\[Engines\]\[datetime\]\[\w+ \d+, 2026, \d+:\d\d:\d\d\s[AP]M\]$/);
  });
  test('tag posts match a slug or a name, in any case; no limit gives up to 10', () => {
    assert.equal(out('{{ blog_recent_tag_posts("default", "ENGINES")|map(attribute="id")|join(",") }}|{{ blog_recent_tag_posts("default", "compilers")|map(attribute="id")|join(",") }}'), '402,400|402,401');
    assert.equal(out('{{ blog_recent_tag_posts("default", "Engines")|length }}'), '2');
  });
  test('popular posts warn when there are no view counts to rank by', () => {
    const s2 = new SqliteBlog();
    importBlogJson(s2, { ...snapshot, posts: snapshot.posts.map((p: Record<string, unknown>) => ({ ...p, views: null })) });
    const env = createHublEnvironment({ loader: new MemoryLoader({ 't.html': '{{ blog_popular_posts("default")|map(attribute="id")|join(",") }}' }), providers: { blog: s2 }, site: { domain: 'www.example.com' } });
    const res = env.getTemplate('t.html').renderWithDetails({});
    assert.equal(res.output, '402,401,400');
    assert.match(res.warnings[0].message, /page-view analytics/);
  });
  test('unknown blog or post warns and gives nothing', () => {
    assert.equal(out('{{ blog_recent_posts(999, 5)|length }}'), '0');
    assert.match(warnings('{{ blog_recent_posts(999, 5) }}')[0], /no blog with id "999"/);
    assert.match(warnings('{{ blog_post_by_id(999) }}')[0], /no post has the id "999"/);
  });
  test('blog_post_by_id finds drafts and scheduled posts too', () => {
    assert.equal(out('{{ blog_post_by_id(403).name }}|{{ blog_post_by_id(404).name }}|{{ blog_recent_posts("default", 10)|length }}'), 'Draft|Scheduled|3');
    assert.equal(out('{{ blog_post_by_id(403).state }}|{{ blog_post_by_id(404).state }}|{{ blog_post_by_id(400).state }}'), 'DRAFT|SCHEDULED|PUBLISHED');
    // An author's slug must match exactly; a tag's may be in any case.
    assert.equal(out('{{ blog_recent_author_posts("default", "ADA-LOVELACE", 5)|length }}|{{ blog_recent_author_posts("default", "ada-lovelace", 5)|length }}'), '0|2');
  });
  test('content_by_id finds posts (drafts too) and listing pages', () => {
    assert.equal(out('{% set p = content_by_id(400) %}{{ p }}|{{ p.name == blog_post_by_id(400).name }}|{{ content_by_id(403).state }}|{{ content_by_ids([400, 401])|length }}'),
      `${out('{{ blog_post_by_id(400) }}')}|true|DRAFT|2`);
    assert.deepEqual(warnings('{{ content_by_id(400) }}'), []);
    const s2 = new SqliteBlog();
    importBlogJson(s2, { blogs: [{ id: 100, name: 'News', slug: 'news', listingPageId: 555 }] });
    const env = createHublEnvironment({ loader: new MemoryLoader({ 't.html': '{% set l = content_by_id(555) %}{{ l }}|{{ l.html_title }}|{{ l.slug }}|{{ l.content_group_id }}|{{ l.absolute_url }}' }), providers: { blog: s2 }, site: { domain: 'www.example.com' } });
    assert.equal(env.getTemplate('t.html').renderWithDetails({}).output, 'BlogListingPage 555 News listing page||news|100|https://www.example.com/news');
  });
  test('without a blog provider, functions warn', () => {
    const env = createHublEnvironment({ loader: new MemoryLoader({ 't.html': '{{ blog_recent_posts("default", 3)|length }}' }) });
    const r = env.getTemplate('t.html').renderWithDetails({});
    assert.equal(r.output, '0');
    assert.match(r.warnings[0].message, /no blog data source/);
  });
});

describe('blog pages', () => {
  test('listing: contents, paging, group', () => {
    const t = '{{ is_listing_view }}|{{ group.public_title }}|{{ contents|map(attribute="id")|join(",") }}|{{ current_page_num }}|{{ next_page_num }}|{{ last_page_num }}|{{ contents.total_page_count }}|{{ contents.total_count }}';
    // A page number that doesn't exist is 0 (last_page_num is the previous page).
    assert.equal(out(t, { blog: 'default' }), 'true|Field Notes|402,401|1|2|0|2|3');
    assert.equal(out(t, { blog: 'default', path: 'page/2' }), 'true|Field Notes|400|2|0|1|2|3');
    assert.equal(out('{{ blog_page_link(2) }}', { blog: 'default', path: 'tag/engines' }), 'https://www.example.com/notes/tag/engines/page/2');
    // The links use the tag's own slug, whatever case the URL had.
    assert.equal(out('{{ blog_page_link(2) }}|{{ content.absolute_url }}', { blog: 'default', path: 'tag/ENGINES' }), 'https://www.example.com/notes/tag/engines/page/2|https://www.example.com/notes/tag/engines');
  });
  test('tag, author, archive and all listings', () => {
    // tag is the tag's slug, like topic, not the tag object.
    assert.equal(out('{{ topic }}|{{ tag }}|{{ tag.name }}|{{ contents|map(attribute="id")|join(",") }}', { path: 'tag/engines' }), 'engines|engines||402,400');
    assert.equal(out('{{ blog_author.display_name }}|{{ contents|map(attribute="id")|join(",") }}', { path: 'author/grace-hopper' }), 'Grace Hopper|401');
    assert.equal(out('{{ contents|map(attribute="id")|join(",") }}', { path: 'archive/2026/10' }), '401');
    // Archives and "all" show every post on one page, with no page numbers.
    const unpaged = '{{ contents|map(attribute="id")|join(",") }}|{{ current_page_num }}|{{ next_page_num }}|{{ last_page_num }}|{{ contents.total_page_count }}|{{ simple_list_page }}|{{ blog_page_link(2) }}';
    assert.equal(out(unpaged, { path: 'archive/2026' }), '402,401,400|0|0|0|1|false|https://www.example.com/notes/page/2');
    assert.equal(out(unpaged, { path: 'archive/2026/9' }), '400|0|0|0|1|false|https://www.example.com/notes/page/2');
    assert.equal(out(unpaged, { path: 'all' }), '402,401,400|0|0|0|1|true|https://www.example.com/notes/page/2');
    assert.match(warnings('{{ contents|length }}', { path: 'archive/2026/page/2' })[0], /an archive has no "page\/N".*404/);
    // An empty listing has no pages and no topics.
    assert.equal(out('{{ contents|length }}|{{ contents.total_page_count }}|{{ next_page_num }}|{{ contents_topics }}', { path: 'archive/2025' }), '0|0|0|');
  });
  test('post page: content is the post, with neighbours', () => {
    const t = '{{ is_listing_view }}|{{ content.name|striptags }}|{{ content.id }}|{{ content.previous_post_slug }}|{{ content.next_post_slug }}|{{ page_meta.html_title }}|{{ request.path }}';
    assert.equal(out(t, { path: 'a-0' }), 'false|A-0 and After|401|notes/analytical-engine|notes/note-g|A-0 and After|/notes/a-0');
    assert.equal(out('{{ builtin_body_classes }}', { path: 'a-0' }), '  hs-content-id-401 hs-blog-post hs-blog-id-100');
    // On a post page, name and post_body come in HubSpot's meta-field wrappers.
    assert.equal(out('{{ content.name }}', { path: 'a-0' }), '<span id="hs_cos_wrapper_name" class="hs_cos_wrapper hs_cos_wrapper_meta_field hs_cos_wrapper_type_text" style="" data-hs-cos-general-type="meta_field" data-hs-cos-type="text">A-0 and After</span>');
    assert.match(out('{{ content.post_body }}', { path: 'a-0' }), /^<span id="hs_cos_wrapper_post_body" class="hs_cos_wrapper hs_cos_wrapper_meta_field hs_cos_wrapper_type_rich_text" [^>]*>[\s\S]*<\/span>$/);
  });
  test('post page: post_list_content is the wrapped body', () => {
    assert.equal(out('{{ content.post_list_content == content.post_body }}|{{ content.post_list_content|striptags|trim }}', { path: 'a-0' }), 'true|The first compiler.');
  });
  test('listing page: content is the blog\'s listing page', () => {
    const t = '{{ content }}|{{ content.html_title }}|{{ content.name|striptags }}|{{ page_meta.name }}|{{ page_meta.html_title }}|{{ builtin_body_classes }}';
    // The HTML title is the blog's, then the tag or author and the page number.
    assert.equal(out(t, { path: '' }), 'BlogListingPage 100 Field Notes | Example Co|Field Notes | Example Co|Field Notes listing page|Field Notes|Field Notes | Example Co|  hs-content-id-100 hs-blog-listing hs-blog-id-100');
    assert.equal(out('{{ content.html_title }}', { path: 'page/2' }), 'Field Notes | Example Co (2)');
    assert.equal(out('{{ content.html_title }}', { path: 'tag/engines' }), 'Field Notes | Example Co | Engines');
    assert.equal(out('{{ content }}', { path: 'author/ada-lovelace' }), 'BlogListingPage 100 Field Notes | Example Co | Ada Lovelace');
    assert.equal(out('{{ content.html_title }}', { path: 'all' }), 'Field Notes | Example Co');
    // The name comes wrapped, as a post's does.
    assert.match(out('{{ content.name }}', { path: '' }), /^<span id="hs_cos_wrapper_name" [^>]*>Field Notes listing page<\/span>$/);
  });
  test('contents_topics: the tags of the posts on this page, by name', () => {
    assert.equal(out('{{ contents_topics|map(attribute="slug")|join(",") }}', { path: 'page/2' }), 'engines');
    assert.equal(out('{{ contents_topics|map(attribute="name")|join(",") }}', { path: 'all' }), 'Compilers,Engines');
  });
  test('posts published at the same moment: highest id first, and never each other\'s neighbours', () => {
    const s = new SqliteBlog();
    const at = (id: number, publishDate: string) => ({ id, contentGroupId: '1', name: `p${id}`, slug: `b/p${id}`, publishDate, state: 'PUBLISHED' });
    importBlogJson(s, { blogs: [{ id: 1, slug: 'b' }], posts: [at(5, '2026-01-01T00:00:00Z'), at(30, '2026-02-01T00:00:00Z'), at(200, '2026-02-01T00:00:00Z'), at(40, '2026-02-01T00:00:00Z'), at(7, '2026-03-01T00:00:00Z')] });
    const show = (src: string, path: string) => createHublEnvironment({ loader: new MemoryLoader({ 't.html': src }), providers: { blog: s }, site: { blogPage: { path } } }).getTemplate('t.html').renderWithDetails({}).output;
    assert.equal(show('{{ contents|map(attribute="id")|join(",") }}', 'all'), '7,200,40,30,5');
    // 200 and 30 were published with 40: previous is older, next is newer.
    assert.equal(show('{{ content.previous_post_name }}|{{ content.next_post_name }}', 'p40'), 'p5|p7');
    assert.equal(show('{{ content.previous_post_name }}', 'p7'), 'p200');
    assert.equal(show('{{ content.next_post_name }}', 'p5'), 'p30');
  });
  test('a path that names nothing warns once, as HubSpot 404s', () => {
    const w = warnings('{{ content.name }}{{ contents|length }}', { path: 'nope' });
    assert.equal(w.length, 1);
    assert.match(w[0], /no published post .* "nope".*404/);
    assert.match(warnings('{{ current_page_num }}', { path: 'page/9' })[0], /past the last page \(2\).*404/);
    assert.match(warnings('{{ content.name }}', { path: 'notes/a-0' })[0], /no published post/);
    assert.match(warnings('{{ contents }}', { path: 'draft' })[0], /no published post/);
  });
  test('site config checks blogPage', () => {
    assert.doesNotThrow(() => checkSiteConfig({ blogPage: { blog: 100, path: 'a-0' } }));
    assert.throws(() => checkSiteConfig({ blogPage: { path: 3 } }), /blogPage.path/);
    assert.throws(() => checkSiteConfig({ blogPage: 'x' }), /"blogPage" should be/);
  });
});

describe('serve: routes with blog', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { before, after } = await import('node:test');
  const { createDevServer, checkRoutes } = await import('../src/index.ts');
  const dir = mkdtempSync(join(tmpdir(), 'hublocal-blog-'));
  let dev: ReturnType<typeof createDevServer>;
  let base: string;
  before(async () => {
    mkdirSync(join(dir, 'templates'));
    writeFileSync(join(dir, 'templates/list.html'), 'list {{ contents|map(attribute="id")|join(",") }} {{ request.path }}');
    writeFileSync(join(dir, 'templates/post.html'), 'post {{ content.title }}');
    dev = createDevServer({ root: dir, reload: false, routes: { '/notes': { template: 'templates/list.html', postTemplate: 'templates/post.html', blog: 'default' } }, env: { providers: { blog: store } } });
    await new Promise<void>((done) => dev.server.listen(0, '127.0.0.1', () => done()));
    base = `http://127.0.0.1:${(dev.server.address() as { port: number }).port}`;
  });
  after(async () => { await dev.close(); rmSync(dir, { recursive: true, force: true }); });

  test('the listing, its pages, tag listings and posts', async () => {
    assert.equal(await (await fetch(`${base}/notes`)).text(), 'list 402,401 /notes');
    assert.equal(await (await fetch(`${base}/notes/page/2`)).text(), 'list 400 /notes/page/2');
    assert.equal(await (await fetch(`${base}/notes/tag/compilers`)).text(), 'list 402,401 /notes/tag/compilers');
    assert.equal(await (await fetch(`${base}/notes/a-0`)).text(), 'post A-0 and After');
  });
  test('a path naming nothing is a 404 that says why', async () => {
    const r = await fetch(`${base}/notes/nope`);
    assert.equal(r.status, 404);
    assert.match(await r.text(), /no published post/);
    assert.equal((await fetch(`${base}/notes/page/9`)).status, 404);
  });
  test('a blog route naming a blog that doesn\'t exist is a 404 at its own path too', async () => {
    const bad = createDevServer({ root: dir, reload: false, routes: { '/x': { template: 'templates/list.html', blog: 999 } }, env: { providers: { blog: store } } });
    await new Promise<void>((done) => bad.server.listen(0, '127.0.0.1', () => done()));
    try {
      const r = await fetch(`http://127.0.0.1:${(bad.server.address() as { port: number }).port}/x`);
      assert.equal(r.status, 404);
      assert.match(await r.text(), /no blog with id &quot;999&quot;|no blog with id "999"/);
    } finally { await bad.close(); }
  });
  test('checkRoutes checks blog routes', () => {
    assert.throws(() => checkRoutes({ '/b': { template: 't.html', postTemplate: 'p.html' } }), /needs "blog"/);
    assert.throws(() => checkRoutes({ '/b': { template: 't.html', blog: true } }), /blog id/);
    assert.throws(() => checkRoutes({ '/b': { template: 't.html', blog: 1, hubdbTable: 't' } }), /not both/);
  });
});

describe('blog archives use the portal time zone everywhere', async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const { after } = await import('node:test');
  const { createDevServer } = await import('../src/index.ts');
  const dir = mkdtempSync(join(tmpdir(), 'hublocal-blogtz-'));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const db = join(dir, 'tz.sqlite');
  const tz = new SqliteBlog(db);
  // 02:00 UTC on Nov 1 is still Oct 31 in New York.
  importBlogJson(tz, { blogs: [{ id: 1, slug: 't', postsPerListingPage: 1 }], posts: [
    { id: 2, contentGroupId: '1', slug: 't/late', publishDate: '2026-11-01T02:00:00Z', state: 'PUBLISHED' },
    { id: 3, contentGroupId: '1', slug: 't/mid', publishDate: '2026-10-15T12:00:00Z', state: 'PUBLISHED' },
  ] });
  tz.close();
  writeFileSync(join(dir, 'l.html'), '{{ contents|map(attribute="id")|join(",") }}');

  test('render --timezone', () => {
    const cli = fileURLToPath(new URL('../src/cli/index.ts', import.meta.url));
    const r = spawnSync(process.execPath, [cli, 'render', 'l.html', '--db', db, '--timezone', 'America/New_York', '--blog', 'default', '--blog-path', 'archive/2026/10'], { cwd: dir, encoding: 'utf8' });
    assert.equal(r.stderr, '');
    assert.equal(r.stdout, '2,3');
  });
  test('serve with a time zone', async () => {
    const dev = createDevServer({ root: dir, reload: false, routes: { '/t': { template: 'l.html', blog: 'default' } }, env: { providers: { blog: new SqliteBlog(db, { readOnly: true }) }, timeZone: 'America/New_York' } });
    await new Promise<void>((done) => dev.server.listen(0, '127.0.0.1', () => done()));
    const base = `http://127.0.0.1:${(dev.server.address() as { port: number }).port}`;
    try {
      assert.equal(await (await fetch(`${base}/t/archive/2026/10`)).text(), '2,3');
      assert.equal((await fetch(`${base}/t/archive/2026/13`)).status, 404);
    } finally { await dev.close(); }
  });
});
