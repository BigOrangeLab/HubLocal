// SPDX-License-Identifier: GPL-3.0-or-later
//
// HubSpot blogs, backed by a BlogProvider (see src/providers/blog-sqlite.ts).
//
// Functions:
//   blog_recent_posts(blog, limit)                 newest published posts
//   blog_recent_tag_posts(blog, tag_slugs, limit, "AND"|"OR")   ... with any (or all) of these tags
//   blog_recent_author_posts(blog, author_slug, limit)
//   blog_popular_posts(blog, limit, tags)          by the posts' "views" field, else newest (HubSpot: page views)
//   blog_tags(blog, limit)  blog_authors(blog, limit)  blog_total_post_count(blog)
//   blog_by_id(blog_id)  blog_post_by_id(post_id)
//   blog_topics and blog_recent_topic_posts: the old names of blog_tags and blog_recent_tag_posts
//   blog_all_posts_url(blog)  blog_tag_url(blog, slug)  blog_author_url(blog, slug)
//   blog_post_archive_url(blog, year, month, day)  blog_page_link(page)
// `blog` is a blog id or "default" (the blog with the lowest id).
//
// Blog pages (site.blogPage: a blog and a path under it, as a URL would give):
//   ""                    listing, page 1         "page/2"          listing, page 2
//   "tag/news[/page/2]"   a tag's listing         "author/ada[/page/2]"  an author's listing
//   "archive/2026[/11[/2]]"  posts from that year, month or day, unpaged
//   "all"                 every post, unpaged     anything else     the post with that slug
// Listing pages set contents, contents_topics, current_page_num,
// next_page_num, last_page_num (the previous page), topic, blog_author,
// group and is_listing_view; a post page sets content to the post.
//
// Checked on HubSpot (December 2026): the functions and how posts, authors,
// tags and blogs print (template previews of a real blog), and listing pages,
// post pages, post order and the default limit (a live test blog).
// See docs/blog.md and #34.

import type { Environment, RenderContext } from '../core/environment.ts';
import { splitKwargs, toStr, isNum, withListAttrs, ZonedDate, TO_STRING } from '../core/runtime.ts';
import { formatStyled } from '../core/dates.ts';
import { MetaField, PAGE_META_NAME, BODY_CLASSES } from './meta-field.ts';
import { addContentSource } from './content.ts';
import type { BlogObject, BlogProvider } from '../providers/types.ts';

type Obj = Record<string, unknown>;

export interface BlogPageConfig {
  /** The blog's id, or "default". */
  blog?: string | number;
  /** The path under the blog: "", "my-post", "tag/news", "author/ada", "page/2", "archive/2026/11", "all". A list is the URL's parts, already decoded. */
  path?: string | string[];
}

export interface BlogPage {
  blog: BlogObject;
  post: BlogObject | null;
  tag: BlogObject | null;
  author: BlogObject | null;
  /** The posts this listing shows, all pages (newest first). Empty for a post page. */
  listed: BlogObject[];
  page: number;
  /** "all" for the unpaged list of every post. */
  all: boolean;
  /** The listing shows every post at once, with no page numbers: "all" and the archives. */
  unpaged: boolean;
  /** The listing's own URL path under the blog, without /page/N: "", "tag/news", ... */
  base: string;
}

interface Urls {
  scheme: string;
  domain: string;
  /** The portal's time zone, for archive dates and publish_date_local_time. */
  timeZone?: string;
  /** The portal's locale, for publish_date_localized. */
  locale?: string;
  /** The portal (hub) id, which a blog prints with. */
  portalId?: number;
}

const LIMIT_MAX = 200;
const PAGE_SIZE = 10;
const s = (v: unknown) => (v === null || v === undefined ? '' : String(v));
/** HubSpot ids are longs: numbers when they fit, else text. */
const idNum = (v: unknown) => (/^\d+$/.test(s(v)) && Number.isSafeInteger(Number(v)) ? Number(v) : v ?? null);
const ms = (v: unknown): number | null => {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v) { const t = /^\d+$/.test(v) ? Number(v) : Date.parse(v); return Number.isNaN(t) ? null : t; }
  return null;
};
const slugOf = (o: BlogObject | null) => s(o?.data.slug);
/** Numeric ids compare as numbers (they're too big for a double), others as text. */
const compareIds = (a: string, b: string) => {
  if (/^\d+$/.test(a) && /^\d+$/.test(b)) { const x = BigInt(a), y = BigInt(b); return x < y ? -1 : x > y ? 1 : 0; }
  return a < b ? -1 : a > b ? 1 : 0;
};
/** An id argument as text: 100.0 (a Double) is "100". */
const idText = (v: unknown) => (isNum(v) && Number.isInteger(Number(v)) ? String(Number(v)) : toStr(v).trim());

/** Everything a render needs, worked out once. */
export class BlogIndex {
  readonly blogs: BlogObject[];
  /** Published posts, newest first. */
  readonly posts: BlogObject[];
  /** Every post, drafts and scheduled posts too (blog_post_by_id finds them). */
  readonly allPosts: BlogObject[];
  private readonly authors = new Map<string, BlogObject>();
  private readonly tags = new Map<string, BlogObject>();

  readonly urls: Urls;

  constructor(provider: BlogProvider, urls: Urls, now = Date.now()) {
    this.urls = urls;
    this.blogs = provider.list('blog');
    for (const a of provider.list('author')) this.authors.set(a.id, a);
    for (const t of provider.list('tag')) this.tags.set(t.id, t);
    // Newest first; posts published at the same moment go highest id first
    // (checked on a live blog).
    this.allPosts = provider.list('post');
    this.posts = this.allPosts.filter((p) => isPublished(p, now))
      .sort((a, b) => (ms(b.data.publishDate) ?? 0) - (ms(a.data.publishDate) ?? 0) || compareIds(b.id, a.id));
  }

  /** A blog by id, or the default (lowest id) for "default" or nothing. */
  blog(ref: unknown): BlogObject | null {
    if (ref === undefined || ref === null || s(ref) === '' || s(ref).toLowerCase() === 'default') return this.blogs[0] ?? null;
    return this.blogs.find((b) => b.id === idText(ref)) ?? null;
  }

  postsOf(blog: BlogObject): BlogObject[] {
    return this.posts.filter((p) => s(p.data.contentGroupId) === blog.id);
  }
  author(p: BlogObject): BlogObject | null { return this.authors.get(s(p.data.blogAuthorId)) ?? null; }
  tagsOf(p: BlogObject): BlogObject[] {
    const ids = Array.isArray(p.data.tagIds) ? p.data.tagIds : [];
    return ids.map((id) => this.tags.get(s(id))).filter((t): t is BlogObject => !!t);
  }
  /** A tag or author by slug, in any case. */
  tagBySlug(slug: string): BlogObject | null { return [...this.tags.values()].find((t) => slugOf(t).toLowerCase() === slug.toLowerCase()) ?? null; }
  authorBySlug(slug: string): BlogObject | null { return [...this.authors.values()].find((a) => slugOf(a).toLowerCase() === slug.toLowerCase()) ?? null; }

  blogUrl(b: BlogObject): string {
    const abs = s(b.data.absoluteUrl);
    if (abs) return abs.replace(/\/+$/, '');
    const slug = slugOf(b).replace(/^\/+|\/+$/g, '');
    return `${this.urls.scheme}://${this.urls.domain}${slug ? `/${slug}` : ''}`;
  }
  /** The post's URL: its "url", else the domain and its slug (which starts with the blog's slug). */
  postUrl(p: BlogObject, b: BlogObject | null): string {
    const url = s(p.data.url);
    if (url) return url;
    const slug = slugOf(p).replace(/^\/+/, '');
    const blogSlug = b ? slugOf(b).replace(/^\/+|\/+$/g, '') : '';
    if (b && blogSlug && !slug.startsWith(`${blogSlug}/`)) return `${this.blogUrl(b)}/${slug}`;
    return `${this.urls.scheme}://${this.urls.domain}/${slug}`;
  }
  /** A post's slug as a URL under its blog gives it ("news/hello" under "news" is "hello"). */
  relativeSlug(p: BlogObject, b: BlogObject): string {
    const slug = slugOf(p).replace(/^\/+/, '');
    const blogSlug = slugOf(b).replace(/^\/+|\/+$/g, '');
    return blogSlug && slug.startsWith(`${blogSlug}/`) ? slug.slice(blogSlug.length + 1) : slug;
  }
  blogOfPost(p: BlogObject): BlogObject | null { return this.blogs.find((b) => b.id === s(p.data.contentGroupId)) ?? null; }

  // ---- what templates see ----

  groupView(b: BlogObject): Obj {
    const d = b.data;
    const name = s(d.name);
    return {
      id: idNum(b.id),
      name,
      public_title: s(d.publicTitle) || name,
      html_title: s(d.htmlTitle) || s(d.publicTitle) || name,
      description: s(d.description),
      slug: slugOf(b),
      absolute_url: this.blogUrl(b),
      language: d.language ?? null,
      allow_comments: d.allowComments ?? false,
      // Printed, a blog is Java's toString of HubSpot's ContentGroup (checked on a portal).
      [TO_STRING]: () => `'${name}' blog (${b.id}) of hub id ${this.urls.portalId ?? 0}`,
    };
  }

  tagView(t: BlogObject): Obj {
    const name = s(t.data.name);
    // A tag prints as its name (checked on a portal).
    return { id: idNum(t.id), name, label: name, slug: slugOf(t), [TO_STRING]: () => name };
  }

  authorView(a: BlogObject, b: BlogObject | null): Obj {
    const d = a.data;
    const display = s(d.displayName) || s(d.fullName) || s(d.name);
    const social = ['website', 'twitter', 'facebook', 'linkedin'].some((k) => s(d[k]));
    return {
      id: idNum(a.id),
      display_name: display,
      full_name: s(d.fullName) || display,
      slug: slugOf(a),
      email: s(d.email),
      bio: s(d.bio),
      avatar: s(d.avatar),
      website: s(d.website),
      twitter: s(d.twitter),
      facebook: s(d.facebook),
      linkedin: s(d.linkedin),
      has_social_profiles: social,
      name: display,
      label: display,
      // Empty on a portal; blog_author_url gives the author's page.
      url: '',
      // An author prints as its display name (checked on a portal).
      [TO_STRING]: () => display,
    };
  }

  postView(p: BlogObject): Obj {
    const d = p.data;
    const b = this.blogOfPost(p);
    const author = this.author(p);
    const tags = this.tagsOf(p).map((t) => this.tagView(t));
    const body = s(d.postBody);
    const summary = s(d.postSummary) || summaryOf(body);
    const featured = s(d.featuredImage);
    // name is the post's internal name; title is its title (the HTML title).
    const name = s(d.name) || s(d.title) || s(d.htmlTitle);
    const title = s(d.title) || s(d.htmlTitle) || name;
    const authorView = author ? this.authorView(author, b) : null;
    const published = ms(d.publishDate);
    const url = this.postUrl(p, b);
    const tz = this.urls.timeZone ?? 'UTC';
    return {
      id: idNum(p.id),
      name,
      label: name,
      title,
      html_title: s(d.htmlTitle) || title,
      page_title: s(d.pageTitle) || title,
      slug: slugOf(p),
      absolute_url: url,
      url,
      post_body: body,
      post_summary: summary,
      // Its own field; else the summary, without trailing whitespace.
      post_list_content: typeof d.postListContent === 'string' ? d.postListContent : summary.replace(/\s+$/, ''),
      featured_image: featured,
      featured_image_alt_text: s(d.featuredImageAltText),
      use_featured_image: typeof d.useFeaturedImage === 'boolean' ? d.useFeaturedImage : !!featured,
      post_list_summary_featured_image: featured,
      meta_description: s(d.metaDescription),
      publish_date: published === null ? null : new Date(published),
      // Text: the date and time in the portal's zone and locale, medium style.
      publish_date_localized: published === null ? '' : formatStyled(new Date(published), 'datetime', 'medium', tz, this.urls.locale ?? 'en-US'),
      publish_date_local_time: published === null ? null : new ZonedDate(published, tz),
      created: ms(d.created),
      updated: ms(d.updated),
      // blog_post_by_id can give a draft or a scheduled post, with its own state (checked on a portal).
      state: s(d.state) || 'PUBLISHED',
      language: d.language ?? null,
      content_group_id: idNum(d.contentGroupId),
      parent_blog: b ? this.groupView(b) : null,
      blog_post_author: authorView,
      blog_author: authorView,
      // The post's legacy author name, which is empty for blog authors (checked on a portal).
      author_name: s(d.authorName),
      tag_list: tags,
      topic_list: tags,
      // A post prints as Java's toString of HubSpot's BlogPost (checked on a portal).
      [TO_STRING]: () => `BlogPost ${p.id} ${title}`,
    };
  }
}

/** Published, and not scheduled for later. */
function isPublished(p: BlogObject, now: number): boolean {
  const state = s(p.data.currentState || p.data.state).toUpperCase();
  if (state && state !== 'PUBLISHED' && state !== 'PUBLISHED_OR_SCHEDULED') return false;
  if (p.data.archived === true || p.data.archivedInDashboard === true) return false;
  const t = ms(p.data.publishDate);
  return t === null || t <= now;
}

/** Year, month and day of a time in a zone (UTC by default). */
function ymd(t: number, tz = 'UTC'): number[] {
  let parts: Intl.DateTimeFormatPart[];
  try { parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric' }).formatToParts(t); } catch { return ymd(t); }
  const get = (k: string) => Number(parts.find((p) => p.type === k)?.value);
  return [get('year'), get('month'), get('day')];
}

/** A post's summary: what comes before <!--more-->, else the whole body. */
export function summaryOf(body: string): string {
  const m = /<!--\s*more\s*-->/i.exec(body);
  return m ? body.slice(0, m.index) : body;
}

/** Posts per listing page: the blog's postsPerListingPage, else 10. */
export const pageSizeOf = (b: BlogObject) => Number(b.data.postsPerListingPage) || PAGE_SIZE;

/** Find what a blog URL path names. Throws with a message when it names nothing (HubSpot shows its 404 page then). */
export function resolveBlogPage(index: BlogIndex, cfg: BlogPageConfig): BlogPage {
  const blog = index.blog(cfg.blog);
  if (!blog) {
    throw new Error(index.blogs.length ? `there's no blog with id "${s(cfg.blog)}"; the blogs are ${index.blogs.map((b) => `${b.id} (${s(b.data.name)})`).join(', ')}` : 'there are no blogs in the database; load some with "hublocal blog import" or "hublocal blog pull"');
  }
  const parts = Array.isArray(cfg.path) ? cfg.path.filter(Boolean) : (cfg.path ?? '').split('/').filter(Boolean);
  const posts = index.postsOf(blog);
  const page = (rest: string[], base: string, listed: BlogObject[], extra: Partial<BlogPage> = {}): BlogPage => {
    let n = 1;
    if (rest.length) {
      if (rest.length !== 2 || rest[0] !== 'page' || !/^[1-9]\d*$/.test(rest[1])) throw new Error(`"${parts.join('/')}" isn't a blog page; listings take "page/N" after them`);
      n = Number(rest[1]);
    }
    // Past the last page is a 404 on HubSpot; page 1 of an empty listing still shows.
    const last = Math.max(1, Math.ceil(listed.length / pageSizeOf(blog)));
    if (n > last) throw new Error(`"${parts.join('/')}" is past the last page (${last})`);
    return { blog, post: null, tag: null, author: null, listed, page: n, all: false, unpaged: false, base, ...extra };
  };
  const [head, second, ...rest] = parts;
  if (!head) return page([], '', posts);
  if (head === 'page') return page(parts, '', posts);
  if (head === 'all' && parts.length === 1) return { ...page([], 'all', posts), all: true, unpaged: true };
  if (head === 'tag' && second) {
    const tag = index.tagBySlug(second);
    if (!tag) throw new Error(`no tag has the slug "${second}"`);
    // The listing's links use the tag's own slug, whatever case the URL had (checked on a live blog).
    return page(rest, `tag/${slugOf(tag)}`, posts.filter((p) => index.tagsOf(p).includes(tag)), { tag });
  }
  if (head === 'author' && second) {
    const author = index.authorBySlug(second);
    if (!author) throw new Error(`no blog author has the slug "${second}"`);
    return page(rest, `author/${slugOf(author)}`, posts.filter((p) => index.author(p) === author), { author });
  }
  if (head === 'archive' && second && /^\d{4}$/.test(second)) {
    // The month and day come straight after the year; "page/N" may follow.
    const date = [second];
    for (const x of rest) { if (date.length < 3 && /^\d{1,2}$/.test(x)) date.push(x); else break; }
    const tail = parts.slice(1 + date.length);
    if ((date[1] && (Number(date[1]) < 1 || Number(date[1]) > 12)) || (date[2] && (Number(date[2]) < 1 || Number(date[2]) > 31))) throw new Error(`"${parts.join('/')}" isn't a date`);
    const match = (p: BlogObject) => {
      const t = ms(p.data.publishDate);
      if (t === null) return false;
      const got = ymd(t, index.urls.timeZone);
      return date.every((x, i) => Number(x) === got[i]);
    };
    // An archive shows all its posts on one page, like "all" (checked on a live blog).
    if (tail.length) throw new Error(`"${parts.join('/')}" isn't a blog page; an archive has no "page/N"`);
    return { ...page([], `archive/${date.join('/')}`, posts.filter(match)), unpaged: true };
  }
  const want = parts.join('/');
  const post = posts.find((p) => index.relativeSlug(p, blog) === want);
  if (!post) throw new Error(`no published post in blog "${s(blog.data.name)}" has the slug "${want}"`);
  return { blog, post, tag: null, author: null, listed: [], page: 1, all: false, unpaged: false, base: '' };
}

/** The page's own `content`: the post, or a listing page's name and URL. */
export function blogPageContent(index: BlogIndex, page: BlogPage): Obj {
  if (page.post) {
    const view = index.postView(page.post);
    // "previous" is the newest post published before this one, "next" the
    // oldest published after it. A post published at the same moment is
    // neither (checked on a live blog).
    const list = index.postsOf(page.blog);
    const when = ms(page.post.data.publishDate) ?? 0;
    const older = list.find((p) => (ms(p.data.publishDate) ?? 0) < when) ?? null;
    const newer = list.findLast((p) => (ms(p.data.publishDate) ?? 0) > when) ?? null;
    for (const [key, p] of [['next', newer], ['previous', older]] as const) {
      view[`${key}_post_name`] = p ? s(p.data.name) : null;
      view[`${key}_post_slug`] = p ? slugOf(p) : null;
      view[`${key}_post_featured_image`] = p ? s(p.data.featuredImage) : null;
      view[`${key}_post_featured_image_alt_text`] = p ? s(p.data.featuredImageAltText) : null;
    }
    // On a post page, HubSpot wraps the post's name and body in meta-field
    // wrappers, as the editor does (checked in a blog template preview).
    // label is the same field as name, and wrapped too.
    view.name = view.label = new MetaField('name', 'text', s(view.name));
    // post_list_content is the whole body, wrapped the same way.
    view.post_body = view.post_list_content = new MetaField('post_body', 'rich_text', s(view.post_body));
    (view as Record<symbol, unknown>)[BODY_CLASSES] = `  hs-content-id-${page.post.id} hs-blog-post hs-blog-id-${page.blog.id}`;
    return view;
  }
  // A listing shows the blog's listing page: its own name (wrapped), and the
  // blog's HTML title with the tag or author and the page number after it,
  // as a live blog showed. page_meta.name stays the blog's title.
  const d = page.blog.data;
  const group = index.groupView(page.blog);
  const id = s(d.listingPageId) || page.blog.id;
  // The listing page's name isn't in the blog's data. HubSpot names the page
  // it makes "<blog name> listing page"; listingPageName overrides that.
  const name = new MetaField('name', 'text', s(d.listingPageName) || `${s(d.name)} listing page`);
  const who = page.tag ? s(page.tag.data.name) : page.author ? s(index.authorView(page.author, page.blog).display_name) : '';
  const htmlTitle = page.unpaged ? s(d.htmlTitle) : `${s(d.htmlTitle)}${who ? ` | ${who}` : ''}${page.page > 1 ? ` (${page.page})` : ''}`;
  const url = `${index.blogUrl(page.blog)}${page.base ? `/${page.base}` : ''}${page.page > 1 ? `/page/${page.page}` : ''}`;
  return {
    id: idNum(id), name, label: name, html_title: htmlTitle, meta_description: group.description,
    absolute_url: url, slug: url.replace(/^\w+:\/\/[^/]+\/?/, ''), state: 'PUBLISHED',
    [PAGE_META_NAME]: group.public_title,
    [BODY_CLASSES]: `  hs-content-id-${id} hs-blog-listing hs-blog-id-${page.blog.id}`,
    [TO_STRING]: () => `BlogListingPage ${id} ${htmlTitle || name.toString()}`,
  };
}

/**
 * A blog's listing page as content_by_id gives it: printing as
 * "BlogListingPage <id> <name>", with an empty html_title, the blog's slug,
 * and the blog as its content group (checked on a portal).
 */
function listingPageContent(index: BlogIndex, b: BlogObject): Obj {
  const d = b.data;
  const id = s(d.listingPageId);
  const name = s(d.listingPageName) || `${s(d.name)} listing page`;
  const url = index.blogUrl(b);
  return {
    id: idNum(id), name, label: name, html_title: '', slug: url.replace(/^\w+:\/\/[^/]+\/?/, ''), absolute_url: url, url,
    state: 'PUBLISHED', content_group_id: idNum(b.id), template_path: s(d.listingTemplatePath),
    [TO_STRING]: () => `BlogListingPage ${id} ${name}`,
  };
}

export interface BlogOptions { provider?: BlogProvider; page?: BlogPageConfig; urls: Urls }

export interface Blog {
  /** The blog page's own content fields (for site.ts's `content`), or null. */
  content: (ctx: RenderContext) => Obj | null;
  register: (env: Environment) => void;
}

/** Blog support for one environment: page lookup shared by `content` and the blog globals. */
export function createBlog(opts: BlogOptions): Blog {
  const { provider } = opts;
  const indexFor = (ctx: RenderContext): BlogIndex | null => {
    if (!provider) return null;
    if (!ctx.extras.has('hubl:blog')) ctx.extras.set('hubl:blog', new BlogIndex(provider, opts.urls));
    return ctx.extras.get('hubl:blog') as BlogIndex;
  };
  const pageFor = (ctx: RenderContext): BlogPage | null => {
    if (!opts.page) return null;
    if (ctx.extras.has('hubl:blog-page')) return ctx.extras.get('hubl:blog-page') as BlogPage | null;
    let out: BlogPage | null = null;
    const index = indexFor(ctx);
    if (!index) ctx.warn('blog page: no blog data source configured; load posts with "hublocal blog import" or "hublocal blog pull"');
    else {
      try { out = resolveBlogPage(index, opts.page); } catch (e) { ctx.warn(`blog page: ${(e as Error).message}. HubSpot shows its 404 page here`); }
    }
    ctx.extras.set('hubl:blog-page', out);
    return out;
  };

  const content = (ctx: RenderContext): Obj | null => {
    const page = pageFor(ctx);
    const index = indexFor(ctx);
    return page && index ? blogPageContent(index, page) : null;
  };
  return { content, register: (env) => registerGlobals(env, opts, indexFor, pageFor) };
}

function registerGlobals(env: Environment, opts: BlogOptions, indexFor: (ctx: RenderContext) => BlogIndex | null, pageFor: (ctx: RenderContext) => BlogPage | null): void {
  /** The blog a function names, or null with a warning. */
  const blogArg = (ctx: RenderContext, fn: string, ref: unknown): { index: BlogIndex; blog: BlogObject } | null => {
    const index = indexFor(ctx);
    if (!index) { ctx.warn(`${fn}: no blog data source configured; load posts with "hublocal blog import" or "hublocal blog pull"`); return null; }
    const blog = index.blog(ref);
    if (!blog) { ctx.warn(`${fn}: ${index.blogs.length ? `there's no blog with id "${toStr(ref)}"; use a blog id or "default"` : 'there are no blogs in the database'}`); return null; }
    return { index, blog };
  };
  const limitArg = (ctx: RenderContext, fn: string, v: unknown, def: number): number => {
    if (v === undefined || v === null) return def;
    const n = Number(toStr(v));
    if (!Number.isFinite(n)) { ctx.warn(`${fn}: the limit "${toStr(v)}" isn't a number; using ${def}`); return def; }
    if (n < 0) { ctx.warn(`${fn}: the limit ${toStr(v)} is negative, so nothing is returned`); return 0; }
    if (n > LIMIT_MAX) { ctx.warn(`${fn}: HubSpot returns at most ${LIMIT_MAX} posts`); return LIMIT_MAX; }
    return Math.trunc(n);
  };
  const slugsArg = (v: unknown): string[] => (Array.isArray(v) ? v.map(toStr) : toStr(v ?? '').split(',')).map((x) => x.trim().toLowerCase()).filter(Boolean);
  /** Whether a tag is one of these: by slug or by name, in any case (checked on a portal). */
  const tagIn = (t: BlogObject, want: string[]) => want.includes(slugOf(t).toLowerCase()) || want.includes(s(t.data.name).toLowerCase());

  const posts = (fn: string, pick: (index: BlogIndex, blog: BlogObject, list: BlogObject[], args: unknown[], ctx: RenderContext, kwargs: Record<string, unknown>) => BlogObject[] | null, limitAt: number) =>
    function (this: RenderContext, ...raw: unknown[]) {
      const { args, kwargs } = splitKwargs(raw);
      const a = (i: number, k: string) => (kwargs[k] !== undefined ? kwargs[k] : args[i]);
      const found = blogArg(this, fn, a(0, 'selected_blog'));
      if (!found) return [];
      const list = pick(found.index, found.blog, found.index.postsOf(found.blog), [a(1, ''), a(2, ''), a(3, 'logical_operator')], this, kwargs);
      if (!list) return [];
      // No limit: 10 (HubSpot documents 10 for blog_popular_posts; a portal gave at least 9 for each).
      return list.slice(0, limitArg(this, fn, a(limitAt, 'limit'), 10)).map((p) => found.index.postView(p));
    };

  env.addGlobal('blog_recent_posts', posts('blog_recent_posts', (_i, _b, list) => list, 1));
  const tagPosts = (fn: string) => posts(fn, (index, _b, list, [slugs, , op], ctx) => {
    const want = slugsArg(slugs);
    // "AND": posts with every tag; "OR" (the default): any of them.
    const mode = op === undefined || op === null ? 'OR' : toStr(op).trim().toUpperCase();
    if (mode !== 'AND' && mode !== 'OR') ctx.warn(`${fn}: the logical operator should be "AND" or "OR", not "${toStr(op)}"; using "OR"`);
    return list.filter((p) => {
      const have = index.tagsOf(p);
      return mode === 'AND' ? want.every((w) => have.some((t) => tagIn(t, [w]))) : have.some((t) => tagIn(t, want));
    });
  }, 2);
  env.addGlobal('blog_recent_tag_posts', tagPosts('blog_recent_tag_posts'));
  env.addGlobal('blog_recent_topic_posts', tagPosts('blog_recent_topic_posts'));
  // Unlike tags, the author's slug must match exactly, case included (checked on a portal).
  env.addGlobal('blog_recent_author_posts', posts('blog_recent_author_posts', (index, _b, list, [slug]) =>
    list.filter((p) => slugOf(index.author(p)) === toStr(slug)), 2));
  env.addGlobal('blog_popular_posts', posts('blog_popular_posts', (index, _b, list, [, slugs, positional], ctx, kwargs) => {
    const timeFrame = kwargs.time_frame ?? positional;
    // HubSpot ranks by its own page-view analytics. Locally a post's "views"
    // field ranks it, then newest first.
    if (!list.some((p) => Number(p.data.views))) ctx.warn('blog_popular_posts: HubSpot ranks posts by its page-view analytics, which the local data doesn\'t have, so they are in newest-first order. Add a "views" number to posts in the snapshot to rank them');
    if (timeFrame !== undefined && timeFrame !== null) ctx.warn(`blog_popular_posts: HubLocal has no page views by date, so the time frame "${toStr(timeFrame)}" is ignored; posts are ranked by their "views" field`);
    const want = slugsArg(slugs);
    const tagged = want.length ? list.filter((p) => index.tagsOf(p).some((t) => tagIn(t, want))) : list;
    return tagged.map((p, i) => ({ p, i, v: Number(p.data.views) || 0 })).sort((x, y) => y.v - x.v || x.i - y.i).map((x) => x.p);
  }, 1));

  const tagsFn = (fn: string) => function (this: RenderContext, ref?: unknown, limit?: unknown) {
    const found = blogArg(this, fn, ref);
    if (!found) return [];
    // The tags the blog's posts use, most used first.
    const counts = new Map<BlogObject, number>();
    for (const p of found.index.postsOf(found.blog)) for (const t of found.index.tagsOf(p)) counts.set(t, (counts.get(t) ?? 0) + 1);
    return [...counts].sort((x, y) => y[1] - x[1] || s(x[0].data.name).localeCompare(s(y[0].data.name)))
      .slice(0, limitArg(this, fn, limit, 250)).map(([t]) => found.index.tagView(t));
  };
  env.addGlobal('blog_tags', tagsFn('blog_tags'));
  env.addGlobal('blog_topics', tagsFn('blog_topics'));
  env.addGlobal('blog_authors', function (this: RenderContext, ref?: unknown, limit?: unknown) {
    const found = blogArg(this, 'blog_authors', ref);
    if (!found) return [];
    const seen = new Set<BlogObject>();
    for (const p of found.index.postsOf(found.blog)) { const a = found.index.author(p); if (a) seen.add(a); }
    return [...seen].map((a) => found.index.authorView(a, found.blog)).sort((x, y) => s(x.display_name).localeCompare(s(y.display_name)))
      .slice(0, limitArg(this, 'blog_authors', limit, 250));
  });
  env.addGlobal('blog_total_post_count', function (this: RenderContext, ref?: unknown) {
    const found = blogArg(this, 'blog_total_post_count', ref);
    return found ? found.index.postsOf(found.blog).length : 0;
  });
  env.addGlobal('blog_by_id', function (this: RenderContext, id?: unknown) {
    const found = blogArg(this, 'blog_by_id', id);
    return found ? found.index.groupView(found.blog) : null;
  });
  // content_by_id finds blog posts (drafts too), the same object as
  // blog_post_by_id, and blogs' listing pages (checked on a portal).
  addContentSource(env, (ctx, id) => {
    const index = indexFor(ctx);
    if (!index) return null;
    const p = index.allPosts.find((x) => x.id === id);
    if (p) return index.postView(p);
    const b = index.blogs.find((x) => s(x.data.listingPageId) === id);
    return b ? listingPageContent(index, b) : null;
  });
  env.addGlobal('blog_post_by_id', function (this: RenderContext, id?: unknown) {
    const index = indexFor(this);
    if (!index) { this.warn('blog_post_by_id: no blog data source configured'); return null; }
    // Any post, drafts and scheduled posts too (checked on a portal).
    const p = index.allPosts.find((x) => x.id === idText(id));
    if (!p) { this.warn(`blog_post_by_id: no post has the id "${toStr(id)}"`); return null; }
    return index.postView(p);
  });

  const url = (fn: string, build: (index: BlogIndex, blog: BlogObject, args: unknown[], ctx: RenderContext) => string) =>
    function (this: RenderContext, ref?: unknown, ...args: unknown[]) {
      const found = blogArg(this, fn, ref);
      return found ? build(found.index, found.blog, args, this) : '';
    };
  env.addGlobal('blog_all_posts_url', url('blog_all_posts_url', (i, b) => `${i.blogUrl(b)}/all`));
  // A slug in any case finds the tag or author; anything else (a tag's name,
  // a slug that doesn't exist) gives '' (checked on a portal).
  env.addGlobal('blog_tag_url', url('blog_tag_url', (i, b, [slug]) => {
    const t = i.tagBySlug(toStr(slug ?? '').trim().toLowerCase());
    return t ? `${i.blogUrl(b)}/tag/${encodeURIComponent(slugOf(t))}` : '';
  }));
  env.addGlobal('blog_author_url', url('blog_author_url', (i, b, [slug]) => {
    const a = i.authorBySlug(toStr(slug ?? '').trim().toLowerCase());
    return a ? `${i.blogUrl(b)}/author/${encodeURIComponent(slugOf(a))}` : '';
  }));
  env.addGlobal('blog_post_archive_url', url('blog_post_archive_url', (i, b, args, ctx) => {
    const parts: string[] = [];
    for (const [k, v] of args.slice(0, 3).entries()) {
      if (v === undefined || v === null) break;
      if (!isNum(v) && !/^\d+$/.test(toStr(v))) { ctx.warn(`blog_post_archive_url: the ${['year', 'month', 'day'][k]} "${toStr(v)}" isn't a number`); break; }
      parts.push(k === 0 ? toStr(v) : toStr(v).padStart(2, '0'));
    }
    return `${i.blogUrl(b)}/archive${parts.length ? `/${parts.join('/')}` : ''}`;
  }));
  // On a blog page, the listing's own URL with /page/N, for any N (1 and 0
  // too). Anywhere else, just "/page/N" (both checked on a portal).
  env.addGlobal('blog_page_link', function (this: RenderContext, n?: unknown) {
    const page = pageFor(this);
    const index = indexFor(this);
    const num = toStr(n ?? '');
    if (!page || !index) return `/page/${num}`;
    // The all-posts page and the archives link to the blog's own pages.
    const base = page.unpaged ? '' : page.base;
    return `${index.blogUrl(page.blog)}${base ? `/${base}` : ''}/page/${num}`;
  });

  if (!opts.page) return;
  // Blog page variables. contents is the listing's page of posts, with
  // total_count and total_page_count; it's empty on a post page.
  const listing = (ctx: RenderContext) => { const p = pageFor(ctx); return p && !p.post ? p : null; };
  const pageSize = (p: BlogPage) => (p.unpaged ? Math.max(p.listed.length, 1) : pageSizeOf(p.blog));
  // An empty listing has 0 pages (checked on a live blog's empty archive).
  const lastPage = (p: BlogPage) => Math.ceil(p.listed.length / pageSize(p));
  env.addLazyGlobal('contents', (ctx) => {
    const p = listing(ctx);
    const index = indexFor(ctx);
    if (!p || !index) return withListAttrs([], { total_count: 0, total_page_count: 0 });
    const size = pageSize(p);
    const list = p.listed.slice((p.page - 1) * size, p.page * size).map((x) => index.postView(x));
    return withListAttrs(list, { total_count: p.listed.length, total_page_count: lastPage(p) });
  });
  // The tags of the posts on this page of the listing, by name (a live blog
  // showed only the shown posts' tags). Elsewhere, every tag the blog uses.
  env.addLazyGlobal('contents_topics', (ctx) => {
    const p = pageFor(ctx);
    const index = indexFor(ctx);
    if (!p || !index) return [];
    const size = pageSize(p);
    const shown = p.post ? index.postsOf(p.blog) : p.listed.slice((p.page - 1) * size, p.page * size);
    const used = new Set<BlogObject>();
    for (const post of shown) for (const t of index.tagsOf(post)) used.add(t);
    // With no posts there's no list at all: it prints as nothing, not [].
    if (!shown.length) return null;
    return [...used].sort((x, y) => s(x.data.name).localeCompare(s(y.data.name))).map((t) => index.tagView(t));
  });
  // On a listing, a page number that doesn't exist is 0, and the all-posts
  // page and archives have no page numbers: all three are 0 (checked on a
  // live blog).
  env.addLazyGlobal('current_page_num', (ctx) => { const p = listing(ctx); return p ? (p.unpaged ? 0 : p.page) : null; });
  env.addLazyGlobal('next_page_num', (ctx) => { const p = listing(ctx); return p ? (!p.unpaged && p.page < lastPage(p) ? p.page + 1 : 0) : null; });
  env.addLazyGlobal('last_page_num', (ctx) => { const p = listing(ctx); return p ? (p.unpaged ? 0 : p.page - 1) : null; });
  // topic and tag are both the tag's slug: tag isn't the tag object.
  env.addLazyGlobal('topic', (ctx) => slugOf(listing(ctx)?.tag ?? null) || null);
  env.addLazyGlobal('tag', (ctx) => slugOf(listing(ctx)?.tag ?? null) || null);
  env.addLazyGlobal('blog_author', (ctx) => { const p = listing(ctx); const i = indexFor(ctx); return p?.author && i ? i.authorView(p.author, p.blog) : null; });
  env.addLazyGlobal('is_listing_view', (ctx) => !!listing(ctx));
  env.addLazyGlobal('simple_list_page', (ctx) => !!listing(ctx)?.all);
  env.addLazyGlobal('group', (ctx) => { const p = pageFor(ctx); const i = indexFor(ctx); return p && i ? i.groupView(p.blog) : null; });
}
